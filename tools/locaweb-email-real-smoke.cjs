const fs = require("node:fs/promises");
const { readFileSync, existsSync } = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

loadEnvFile(path.join(process.cwd(), ".env"));

const apiBaseUrl = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001";
const expectedRecipient = "matheus.santos@imobi.tech";
const smokeClientDocument = "54.067.594/0001-87";
const smokeClientName = "Cliente Smoke Locaweb Real";
const smokeContactEmail = "financeiro.smoke@example.com";
const smokeContactName = "Financeiro Smoke";

async function main() {
  validateEnv();
  const now = new Date();
  const artifactDir = path.join(
    process.cwd(),
    "storage",
    "smokes",
    "email",
    "locaweb-real",
    now.toISOString().slice(0, 10),
    now.toISOString().slice(11, 19).replaceAll(":", "")
  );

  await fs.mkdir(artifactDir, { recursive: true });

  try {
    const consultation = await resolveConsultation();
    const accessToken = await login({
      tenantId: consultation.tenantId,
      workspaceId: consultation.workspaceId
    });
    const client = await ensureTestClient(accessToken);
    const clientDetail = await ensurePrimaryContact(accessToken, client.id);
    await ensureProviderAccount(accessToken, client.id, clientDetail, consultation);

    const dispatchCreateResponse = await createDispatch(accessToken, client.id, consultation.id);
    if (dispatchCreateResponse.dispatch.templateKey !== "municipal_debts_found") {
      throw new Error("Template inesperado no dispatch criado");
    }

    const sendResponse = await sendDispatch(accessToken, dispatchCreateResponse.dispatch.id);
    const providerAccepted = sendResponse.events.find((event) => event.eventType === "PROVIDER_ACCEPTED") ?? null;
    const providerMessageId = sendResponse.dispatch.providerMessageId ?? providerAccepted?.providerMessageId ?? null;

    const polled = await pollStatus(accessToken, dispatchCreateResponse.dispatch.id);
    const messageStatusResponse = {
      skipped: false,
      pending: !polled.statusAvailable,
      providerMessageId: providerMessageId ?? polled.providerMessageId ?? null,
      response: polled
    };

    const dbDispatch = await fetchDispatchValidation(dispatchCreateResponse.dispatch.id);

    const metadata = {
      generatedAt: now.toISOString(),
      apiBaseUrl,
      tenantId: consultation.tenantId,
      workspaceId: consultation.workspaceId,
      consultationId: consultation.id,
      clientId: client.id,
      dispatchId: dispatchCreateResponse.dispatch.id,
      env: {
        EMAIL_DELIVERY_MODE: process.env.EMAIL_DELIVERY_MODE,
        EMAIL_REAL_SEND_ENABLED: process.env.EMAIL_REAL_SEND_ENABLED,
        EMAIL_TEST_MODE: process.env.EMAIL_TEST_MODE,
        EMAIL_TEST_RECIPIENT: process.env.EMAIL_TEST_RECIPIENT,
        EMAIL_FROM_ADDRESS: process.env.EMAIL_FROM_ADDRESS,
        LOCAWEB_SMTP_API_BASE_URL: process.env.LOCAWEB_SMTP_API_BASE_URL,
        LOCAWEB_SMTP_TIMEOUT_MS: process.env.LOCAWEB_SMTP_TIMEOUT_MS,
        LOCAWEB_SMTP_ATTACHMENT_SUPPORT: process.env.LOCAWEB_SMTP_ATTACHMENT_SUPPORT,
        LOCAWEB_SMTP_TOKEN: "<present>"
      }
    };

    const summary = {
      dispatchId: dbDispatch.id,
      consultationId: consultation.id,
      clientId: client.id,
      templateKey: dispatchCreateResponse.dispatch.templateKey,
      effectiveRecipients: sendResponse.effectiveRecipients,
      expectedRecipient,
      providerCalled: sendResponse.providerCalled,
      providerName: dbDispatch.providerName,
      providerHttpStatus: dbDispatch.providerHttpStatus,
      providerLocation: dbDispatch.providerLocation,
      providerMessageId: dbDispatch.providerMessageId,
      dispatchStatus: dbDispatch.status,
      dispatchedAt: dbDispatch.dispatchedAt ?? null,
      acceptedAt: dbDispatch.acceptedAt ?? null,
      lastStatusCheckAt: dbDispatch.lastStatusCheckAt ?? null,
      attachmentStatuses: dbDispatch.attachments.map((attachment) => ({
        id: attachment.id,
        fileName: attachment.fileName,
        attachIntent: attachment.attachIntent,
        attachStatus: attachment.attachStatus
      })),
      eventTypes: dbDispatch.events.map((event) => event.eventType),
      statusPolled: dbDispatch.events.some((event) => event.eventType === "STATUS_POLLED"),
      statusPending:
        messageStatusResponse.pending ||
        dbDispatch.events.some(
          (event) =>
            event.eventType === "STATUS_POLLED" &&
            event.payload &&
            typeof event.payload === "object" &&
            event.payload.statusAvailable === false
        )
    };

    await writeJson(path.join(artifactDir, "metadata.json"), metadata);
    await writeJson(path.join(artifactDir, "dispatch-create-response.json"), dispatchCreateResponse);
    await writeJson(path.join(artifactDir, "send-response.json"), sendResponse);
    await writeJson(path.join(artifactDir, "message-status-response.json"), messageStatusResponse);
    await writeJson(path.join(artifactDir, "email-events.json"), dbDispatch.events);
    await writeJson(path.join(artifactDir, "smoke-summary.json"), summary);

    process.stdout.write(`${JSON.stringify(maskDeep(summary), null, 2)}\n`);
  } finally {
    // no-op
  }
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
    EMAIL_TEST_RECIPIENT: expectedRecipient
  };

  for (const [key, expectedValue] of Object.entries(required)) {
    if ((process.env[key] ?? "").trim() !== expectedValue) {
      throw new Error(`ENV_INVALID_${key}`);
    }
  }

  if (!process.env.LOCAWEB_SMTP_TOKEN?.trim()) {
    throw new Error("ENV_INVALID_LOCAWEB_SMTP_TOKEN");
  }

  if (!process.env.EMAIL_FROM_ADDRESS?.trim()) {
    throw new Error("ENV_INVALID_EMAIL_FROM_ADDRESS");
  }
}

async function resolveConsultation() {
  if (process.env.EMAIL_TEST_CONSULTATION_ID?.trim()) {
    const consultation = runSqlJson(`
      select row_to_json(t)
      from (
        select id, "tenantId", "workspaceId", "providerId", "municipalRegistration", status
        from "Consultation"
        where id = '${escapeSql(process.env.EMAIL_TEST_CONSULTATION_ID.trim())}'
        limit 1
      ) t;
    `);

    if (!consultation) {
      throw new Error("EMAIL_TEST_CONSULTATION_ID nao encontrado");
    }

    return consultation;
  }

  const consultation = runSqlJson(`
    select row_to_json(t)
    from (
      select id, "tenantId", "workspaceId", "providerId", "municipalRegistration", status
      from "Consultation"
      where status in ('SUCCESS', 'PARTIAL_SUCCESS')
      order by "createdAt" desc
      limit 1
    ) t;
  `);

  if (!consultation) {
    throw new Error("Nenhuma consultation valida encontrada para smoke");
  }

  return consultation;
}

async function login(context) {
  const response = await fetch(`${apiBaseUrl}/api/v1/auth/token`, {
    method: "POST",
    headers: {
      "content-type": "application/json"
    },
    body: JSON.stringify({
      sub: "smoke-locaweb-real",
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

async function ensureTestClient(token) {
  const clients = await fetchJson(`${apiBaseUrl}/api/v1/clients`, token);
  const normalizedDocument = digitsOnly(smokeClientDocument);
  const existing = clients.find((client) => client.document === normalizedDocument);

  if (existing) {
    return existing;
  }

  return fetchJson(`${apiBaseUrl}/api/v1/clients`, token, {
    method: "POST",
    body: JSON.stringify({
      name: smokeClientName,
      document: smokeClientDocument,
      documentType: "CNPJ"
    })
  });
}

async function ensurePrimaryContact(token, clientId) {
  const detail = await fetchJson(`${apiBaseUrl}/api/v1/clients/${clientId}`, token);
  const contacts = Array.isArray(detail.contacts) ? detail.contacts : [];
  const existing = contacts.find((contact) => contact.email === smokeContactEmail);

  if (!existing) {
    await fetchJson(`${apiBaseUrl}/api/v1/clients/${clientId}/contacts`, token, {
      method: "POST",
      body: JSON.stringify({
        email: smokeContactEmail,
        name: smokeContactName,
        role: "FINANCE",
        isPrimary: true,
        isBilling: true,
        isActive: true
      })
    });
  } else if (!existing.isPrimary || !existing.isBilling || !existing.isActive) {
    await fetchJson(`${apiBaseUrl}/api/v1/clients/${clientId}/contacts`, token, {
      method: "POST",
      body: JSON.stringify({
        email: `financeiro.smoke+${Date.now()}@example.com`,
        name: smokeContactName,
        role: "FINANCE",
        isPrimary: true,
        isBilling: true,
        isActive: true
      })
    });
  }

  return fetchJson(`${apiBaseUrl}/api/v1/clients/${clientId}`, token);
}

async function ensureProviderAccount(token, clientId, clientDetail, consultation) {
  const providerAccounts = Array.isArray(clientDetail.providerAccounts) ? clientDetail.providerAccounts : [];
  const exists = providerAccounts.find(
    (account) =>
      account.providerId === consultation.providerId &&
      account.municipalRegistration === consultation.municipalRegistration
  );

  if (exists) {
    return exists;
  }

  return fetchJson(`${apiBaseUrl}/api/v1/clients/${clientId}/provider-accounts`, token, {
    method: "POST",
    body: JSON.stringify({
      providerId: consultation.providerId,
      municipalRegistration: consultation.municipalRegistration
    })
  });
}

async function createDispatch(token, clientId, consultationId) {
  return fetchJson(`${apiBaseUrl}/api/v1/email-dispatches/dry-run`, token, {
    method: "POST",
    body: JSON.stringify({
      clientId,
      consultationId,
      templateKey: "municipal_debts_found",
      includeAttachments: false
    })
  });
}

async function sendDispatch(token, dispatchId) {
  return fetchJson(`${apiBaseUrl}/api/v1/email-dispatches/${dispatchId}/send`, token, {
    method: "POST",
    body: JSON.stringify({})
  });
}

async function pollStatus(token, dispatchId) {
  return fetchJson(`${apiBaseUrl}/api/v1/email-dispatches/${dispatchId}/poll-status`, token, {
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

async function writeJson(filePath, payload) {
  await fs.writeFile(filePath, JSON.stringify(maskDeep(payload), null, 2));
}

async function fetchDispatchValidation(dispatchId) {
  const dispatch = runSqlJson(`
    select row_to_json(t)
    from (
      select
        id,
        status,
        "providerName",
        "providerHttpStatus",
        "providerLocation",
        "providerMessageId",
        "dispatchedAt",
        "acceptedAt",
        "lastStatusCheckAt"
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
        select id, "fileName", "attachIntent", "attachStatus", "createdAt"
        from "EmailAttachment"
        where "emailDispatchId" = '${escapeSql(dispatchId)}'
      ) t;
    `) ?? [];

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
    attachments,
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
    throw new Error(result.stderr.trim() || "Falha ao consultar banco no container");
  }

  const output = result.stdout.trim();
  if (!output) {
    return null;
  }

  return JSON.parse(output);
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
  return maskCnpj(maskEmail(value));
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

function maskCnpj(value) {
  return value.replace(/\b\d{14}\b/gu, (document) => `${document.slice(0, 2)}**********${document.slice(-2)}`);
}

function digitsOnly(value) {
  return value.replace(/\D/gu, "");
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
