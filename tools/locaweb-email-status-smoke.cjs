const fs = require("node:fs/promises");
const { readFileSync, existsSync } = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

loadEnvFile(path.join(process.cwd(), ".env"));

const apiBaseUrl = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001";
const expectedRecipient = "matheus.santos@imobi.tech";

async function main() {
  const dispatch = resolveDispatch();
  const now = new Date();
  const artifactDir = path.join(
    process.cwd(),
    "storage",
    "smokes",
    "email",
    "status",
    now.toISOString().slice(0, 10),
    now.toISOString().slice(11, 19).replaceAll(":", "")
  );

  await fs.mkdir(artifactDir, { recursive: true });

  const accessToken = await login({
    tenantId: dispatch.tenantId,
    workspaceId: dispatch.workspaceId
  });

  const before = fetchDispatchValidation(dispatch.id);
  const pollResponse = await fetchJson(`${apiBaseUrl}/api/v1/email-dispatches/${dispatch.id}/poll-status`, accessToken, {
    method: "POST",
    body: JSON.stringify({})
  });
  const after = fetchDispatchValidation(dispatch.id);

  const metadata = {
    generatedAt: now.toISOString(),
    apiBaseUrl,
    dispatchId: dispatch.id,
    providerMessageId: dispatch.providerMessageId,
    env: {
      EMAIL_TEST_MODE: process.env.EMAIL_TEST_MODE,
      EMAIL_TEST_RECIPIENT: process.env.EMAIL_TEST_RECIPIENT,
      LOCAWEB_SMTP_TOKEN: "<masked>"
    }
  };

  const summary = {
    dispatchId: dispatch.id,
    providerMessageId: dispatch.providerMessageId,
    previousStatus: before.status,
    currentStatus: after.status,
    providerHttpStatus: after.providerHttpStatus,
    lastStatusCheckAt: after.lastStatusCheckAt,
    statusPolled: after.events.some((event) => event.eventType === "STATUS_POLLED"),
    latestStatusPolledEvent:
      [...after.events].reverse().find((event) => event.eventType === "STATUS_POLLED") ?? null
  };

  await writeJson(path.join(artifactDir, "metadata.json"), metadata);
  await writeJson(path.join(artifactDir, "dispatch-before.json"), before);
  await writeJson(path.join(artifactDir, "poll-status-response.json"), pollResponse);
  await writeJson(path.join(artifactDir, "dispatch-after.json"), after);
  await writeJson(path.join(artifactDir, "email-events.json"), after.events);
  await writeJson(path.join(artifactDir, "smoke-summary.json"), summary);

  process.stdout.write(`${JSON.stringify(maskDeep(summary), null, 2)}\n`);
}

function loadEnvFile(filePath) {
  if (!existsSync(filePath)) {
    return;
  }

  const content = readFileSync(filePath, "utf8");
  for (const line of content.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }

    const separatorIndex = trimmed.indexOf("=");
    if (separatorIndex === -1) {
      continue;
    }

    const key = trimmed.slice(0, separatorIndex).trim();
    if (!key || process.env[key] !== undefined) {
      continue;
    }

    process.env[key] = trimmed.slice(separatorIndex + 1).trim();
  }
}

function resolveDispatch() {
  if (process.env.EMAIL_STATUS_TEST_DISPATCH_ID?.trim()) {
    const selected = runSqlJson(`
      select row_to_json(t)
      from (
        select id, "tenantId", "workspaceId", "providerMessageId"
        from "EmailDispatch"
        where id = '${escapeSql(process.env.EMAIL_STATUS_TEST_DISPATCH_ID.trim())}'
        limit 1
      ) t;
    `);

    if (!selected) {
      throw new Error("EMAIL_STATUS_TEST_DISPATCH_ID nao encontrado");
    }

    return selected;
  }

  const dispatch = runSqlJson(`
    select row_to_json(t)
    from (
      select id, "tenantId", "workspaceId", "providerMessageId"
      from "EmailDispatch"
      where status = 'ACCEPTED'
        and "providerMessageId" is not null
      order by "acceptedAt" desc nulls last, "updatedAt" desc
      limit 1
    ) t;
  `);

  if (!dispatch) {
    throw new Error("Nenhum dispatch ACCEPTED com providerMessageId encontrado");
  }

  return dispatch;
}

async function login(context) {
  const response = await fetch(`${apiBaseUrl}/api/v1/auth/token`, {
    method: "POST",
    headers: {
      "content-type": "application/json"
    },
    body: JSON.stringify({
      sub: "smoke-locaweb-status",
      email: expectedRecipient,
      tenantId: context.tenantId,
      workspaceId: context.workspaceId,
      roles: ["ADMIN", "SYSTEM"]
    })
  });

  if (!response.ok) {
    throw new Error(`Falha ao autenticar no gateway: ${response.status}`);
  }

  const payload = await response.json();
  return payload.accessToken;
}

async function fetchJson(url, token, init = {}) {
  const response = await fetch(url, {
    ...init,
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      ...(init.headers ?? {})
    }
  });

  const text = await response.text();
  const payload = text ? JSON.parse(text) : null;

  if (!response.ok) {
    throw new Error(payload?.message ?? `Falha HTTP ${response.status}`);
  }

  return payload;
}

function fetchDispatchValidation(dispatchId) {
  const dispatch = runSqlJson(`
    select row_to_json(t)
    from (
      select
        id,
        status,
        "fromEmail",
        "providerName",
        "providerHttpStatus",
        "providerLocation",
        "providerMessageId",
        "dispatchedAt",
        "acceptedAt",
        "failedAt",
        "lastStatusCheckAt",
        "lastErrorCode",
        "lastErrorMessage",
        metadata
      from "EmailDispatch"
      where id = '${escapeSql(dispatchId)}'
      limit 1
    ) t;
  `);

  const events =
    runSqlJson(`
      select coalesce(json_agg(t order by t."eventAt" asc), '[]'::json)
      from (
        select id, "providerMessageId", "eventType", "eventAt", source, payload, "createdAt"
        from "EmailEvent"
        where "emailDispatchId" = '${escapeSql(dispatchId)}'
      ) t;
    `) ?? [];

  return {
    ...dispatch,
    events
  };
}

function runSqlJson(sql) {
  const result = spawnSync(
    "docker",
    ["exec", "-i", "fiscal-postgres", "psql", "-U", "fiscal_user", "-d", "fiscal_gateway", "-t", "-A"],
    {
      input: `${sql.trim()}\n`,
      encoding: "utf8"
    }
  );

  if (result.status !== 0) {
    throw new Error(result.stderr.trim() || "Falha ao consultar banco");
  }

  const output = result.stdout.trim();
  return output ? JSON.parse(output) : null;
}

function escapeSql(value) {
  return String(value).replaceAll("'", "''");
}

async function writeJson(filePath, payload) {
  await fs.writeFile(filePath, JSON.stringify(maskDeep(payload), null, 2));
}

function maskDeep(value) {
  if (typeof value === "string") {
    return maskString(value);
  }

  if (Array.isArray(value)) {
    return value.map((entry) => maskDeep(entry));
  }

  if (value && typeof value === "object") {
    const output = {};
    for (const [key, entry] of Object.entries(value)) {
      if (key.toLowerCase().includes("token")) {
        output[key] = "<masked>";
        continue;
      }

      output[key] = maskDeep(entry);
    }
    return output;
  }

  return value;
}

function maskString(value) {
  return value.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/giu, (email) => {
    const [localPart, domain] = email.split("@");
    if (!domain) {
      return "***";
    }

    const visible = localPart.slice(0, 2);
    return `${visible}${"*".repeat(Math.max(localPart.length - 2, 1))}@${domain}`;
  });
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
