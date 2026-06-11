const fs = require("node:fs/promises");
const { existsSync, readFileSync } = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

loadEnvFile(path.join(process.cwd(), ".env"));

const apiBaseUrl = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001";
const expectedRecipient = "matheus.santos@imobi.tech";

async function main() {
  validateEnv();

  const now = new Date();
  const artifactDir = path.join(
    process.cwd(),
    "storage",
    "smokes",
    "email",
    "auto-dispatch",
    now.toISOString().slice(0, 10),
    now.toISOString().slice(11, 19).replaceAll(":", "")
  );

  await fs.mkdir(artifactDir, { recursive: true });

  const consultation = resolveConsultation();
  const accessToken = await login({
    tenantId: consultation.tenantId,
    workspaceId: consultation.workspaceId
  });

  const firstResponse = await postAutoDispatch(accessToken, consultation.id);
  if (!firstResponse.dispatch?.id) {
    throw new Error(`AUTO_DISPATCH_NOT_CREATED:${firstResponse.reason ?? "unknown"}`);
  }

  const secondResponse = await postAutoDispatch(accessToken, consultation.id);
  const dispatchSnapshot = fetchDispatchValidation(firstResponse.dispatch.id);

  const metadata = {
    generatedAt: now.toISOString(),
    apiBaseUrl,
    consultationId: consultation.id,
    tenantId: consultation.tenantId,
    workspaceId: consultation.workspaceId,
    env: {
      EMAIL_FROM_ADDRESS: process.env.EMAIL_FROM_ADDRESS,
      EMAIL_DELIVERY_MODE: process.env.EMAIL_DELIVERY_MODE,
      EMAIL_REAL_SEND_ENABLED: process.env.EMAIL_REAL_SEND_ENABLED,
      EMAIL_TEST_MODE: process.env.EMAIL_TEST_MODE,
      EMAIL_TEST_RECIPIENT: process.env.EMAIL_TEST_RECIPIENT,
      EMAIL_AUTO_DISPATCH_ENABLED: process.env.EMAIL_AUTO_DISPATCH_ENABLED,
      EMAIL_AUTO_DISPATCH_SEND_ENABLED: process.env.EMAIL_AUTO_DISPATCH_SEND_ENABLED,
      EMAIL_AUTO_DISPATCH_TEMPLATE: process.env.EMAIL_AUTO_DISPATCH_TEMPLATE,
      LOCAWEB_SMTP_ATTACHMENT_SUPPORT: process.env.LOCAWEB_SMTP_ATTACHMENT_SUPPORT,
      LOCAWEB_SMTP_TOKEN: "<present>"
    }
  };

  const summary = {
    consultationId: consultation.id,
    provider: consultation.providerCode,
    clientId: firstResponse.client?.id ?? null,
    contactId: firstResponse.contact?.id ?? null,
    debtsCount: firstResponse.debtsCount,
    created: firstResponse.created,
    sent: firstResponse.sent,
    skipped: firstResponse.skipped,
    reason: firstResponse.reason,
    effectiveRecipient: firstResponse.effectiveRecipient,
    dispatchId: firstResponse.dispatch.id,
    dispatchStatus: dispatchSnapshot.status,
    providerHttpStatus: dispatchSnapshot.providerHttpStatus,
    providerMessageId: dispatchSnapshot.providerMessageId,
    duplicateSkipped: secondResponse.skipped,
    duplicateReason: secondResponse.reason,
    attachmentCount: dispatchSnapshot.attachments.length,
    attachmentStatuses: dispatchSnapshot.attachments.map((attachment) => attachment.attachStatus),
    eventTypes: dispatchSnapshot.events.map((event) => event.eventType),
    realRecipientProtected: Array.isArray(firstResponse.effectiveRecipient)
      && firstResponse.effectiveRecipient.length === 1
      && firstResponse.effectiveRecipient[0] === expectedRecipient
  };

  await writeJson(path.join(artifactDir, "metadata.json"), metadata);
  await writeJson(path.join(artifactDir, "auto-dispatch-response.json"), firstResponse);
  await writeJson(path.join(artifactDir, "duplicate-response.json"), secondResponse);
  await writeJson(path.join(artifactDir, "dispatch.json"), dispatchSnapshot.dispatch);
  await writeJson(path.join(artifactDir, "email-events.json"), dispatchSnapshot.events);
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

function validateEnv() {
  const required = {
    EMAIL_DELIVERY_MODE: "real",
    EMAIL_REAL_SEND_ENABLED: "true",
    EMAIL_TEST_MODE: "true",
    EMAIL_TEST_RECIPIENT: expectedRecipient,
    EMAIL_AUTO_DISPATCH_ENABLED: "true",
    EMAIL_AUTO_DISPATCH_SEND_ENABLED: "true",
    EMAIL_AUTO_DISPATCH_TEMPLATE: "municipal_debts_found",
    LOCAWEB_SMTP_ATTACHMENT_SUPPORT: "false"
  };

  for (const [key, expectedValue] of Object.entries(required)) {
    if ((process.env[key] ?? "").trim() !== expectedValue) {
      throw new Error(`ENV_INVALID_${key}`);
    }
  }

  if (!process.env.LOCAWEB_SMTP_TOKEN?.trim()) {
    throw new Error("ENV_INVALID_LOCAWEB_SMTP_TOKEN");
  }

  if ((process.env.EMAIL_FROM_ADDRESS ?? "").trim() !== "no-reply@envio.imobitechbrasil.com.br") {
    throw new Error("ENV_INVALID_EMAIL_FROM_ADDRESS");
  }
}

function resolveConsultation() {
  if (process.env.EMAIL_AUTO_DISPATCH_TEST_CONSULTATION_ID?.trim()) {
    const explicit = runSqlJson(`
      select row_to_json(t)
      from (
        select c.id, c."tenantId", c."workspaceId", p.code as "providerCode"
        from "Consultation" c
        inner join "Provider" p on p.id = c."providerId"
        where c.id = '${escapeSql(process.env.EMAIL_AUTO_DISPATCH_TEST_CONSULTATION_ID.trim())}'
        limit 1
      ) t;
    `);

    if (!explicit) {
      throw new Error("EMAIL_AUTO_DISPATCH_TEST_CONSULTATION_ID nao encontrado");
    }

    return explicit;
  }

  const resolved = runSqlJson(`
    select row_to_json(t)
    from (
      select
        c.id,
        c."tenantId",
        c."workspaceId",
        p.code as "providerCode"
      from "Consultation" c
      inner join "Provider" p on p.id = c."providerId"
      inner join "NormalizedDebt" d on d."consultationId" = c.id
      inner join "ClientProviderAccount" cpa
        on cpa."tenantId" = c."tenantId"
       and cpa."workspaceId" = c."workspaceId"
       and cpa."providerId" = c."providerId"
       and cpa."municipalRegistration" = c."municipalRegistration"
       and cpa.status = 'ACTIVE'
      inner join "Client" cl on cl.id = cpa."clientId" and cl.status = 'ACTIVE'
      inner join "ClientContact" cc on cc."clientId" = cl.id and cc."isActive" = true
      left join "EmailDispatch" ed
        on ed."consultationId" = c.id
       and ed."clientId" = cl.id
       and ed."templateKey" = 'municipal_debts_found'
       and ed.status in ('DRY_RUN', 'READY', 'SENDING', 'ACCEPTED', 'DELIVERED', 'OPENED')
      where c.status = 'SUCCESS'
      group by c.id, c."tenantId", c."workspaceId", p.code, c."createdAt"
      having count(ed.id) = 0
      order by c."createdAt" desc
      limit 1
    ) t;
  `);

  if (!resolved) {
    throw new Error("Nenhuma consultation SUCCESS com debitos e cliente resolvivel foi encontrada");
  }

  return resolved;
}

async function login(context) {
  const response = await fetch(`${apiBaseUrl}/api/v1/auth/token`, {
    method: "POST",
    headers: {
      "content-type": "application/json"
    },
    body: JSON.stringify({
      sub: "smoke-email-auto-dispatch",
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

async function postAutoDispatch(token, consultationId) {
  return fetchJson(`${apiBaseUrl}/api/v1/email-dispatches/auto/from-consultation/${consultationId}`, token, {
    method: "POST",
    body: JSON.stringify({})
  });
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
        "lastErrorCode",
        "lastErrorMessage"
      from "EmailDispatch"
      where id = '${escapeSql(dispatchId)}'
      limit 1
    ) t;
  `);

  if (!dispatch) {
    throw new Error("Dispatch nao encontrado no banco");
  }

  const attachments =
    runSqlJson(`
      select coalesce(json_agg(t order by t."createdAt" asc), '[]'::json)
      from (
        select id, "fileName", "attachStatus", "createdAt"
        from "EmailAttachment"
        where "emailDispatchId" = '${escapeSql(dispatchId)}'
      ) t;
    `) ?? [];

  const events =
    runSqlJson(`
      select coalesce(json_agg(t order by t."eventAt" asc, t."createdAt" asc), '[]'::json)
      from (
        select id, "providerMessageId", "eventType", "eventAt", source, payload, "createdAt"
        from "EmailEvent"
        where "emailDispatchId" = '${escapeSql(dispatchId)}'
      ) t;
    `) ?? [];

  return {
    dispatch,
    attachments,
    events,
    ...dispatch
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
    throw new Error(result.stderr.trim() || "Falha ao consultar banco no container");
  }

  const output = result.stdout.trim();
  if (!output) {
    return null;
  }

  return JSON.parse(output);
}

async function writeJson(filePath, payload) {
  await fs.writeFile(filePath, JSON.stringify(maskDeep(payload), null, 2));
}

function escapeSql(value) {
  return String(value).replaceAll("'", "''");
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
  return maskEmail(maskDocument(value));
}

function maskEmail(value) {
  return value.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/giu, (email) => {
    const [localPart, domain] = email.split("@");
    if (!domain) {
      return "***";
    }

    const visible = localPart.slice(0, 2);
    return `${visible}${"*".repeat(Math.max(localPart.length - 2, 1))}@${domain}`;
  });
}

function maskDocument(value) {
  return value.replace(/\b\d{11,14}\b/gu, (document) => `${document.slice(0, 2)}********${document.slice(-2)}`);
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
