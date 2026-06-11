const fs = require("node:fs/promises");
const path = require("node:path");

const apiBaseUrl = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001";
const dryRunMode = (process.env.EMAIL_DELIVERY_MODE ?? "dry-run") === "dry-run";
const testMode = (process.env.EMAIL_TEST_MODE ?? "true") === "true";
const testRecipient = process.env.EMAIL_TEST_RECIPIENT ?? "matheus.santos@imobi.tech";

async function main() {
  if (!dryRunMode) {
    if (process.env.EMAIL_REAL_SEND_ENABLED !== "true") {
      throw new Error("BLOCKED_REAL_SEND_NOT_ENABLED");
    }

    if (!process.env.LOCAWEB_SMTP_TOKEN) {
      throw new Error("BLOCKED_MISSING_LOCAWEB_TOKEN");
    }
  }

  const timestamp = new Date();
  const artifactDir = path.join(
    process.cwd(),
    "storage",
    "smokes",
    "email",
    "dispatch",
    timestamp.toISOString().slice(0, 10),
    timestamp.toISOString().slice(11, 19).replaceAll(":", "")
  );
  await fs.mkdir(artifactDir, { recursive: true });

  const accessToken = await login();
  const consultationId = process.env.EMAIL_TEST_CONSULTATION_ID ?? await resolveConsultationId(accessToken);
  const client = await ensureTestClient(accessToken);
  const dispatch = await createDryRunDispatch(accessToken, client.id, consultationId);
  const sendResult = await sendDispatch(accessToken, dispatch.dispatch.id);

  const eventTypes = sendResult.events.map((event) => event.eventType);
  const summary = {
    consultationId,
    clientId: client.id,
    dispatchId: dispatch.dispatch.id,
    deliveryMode: sendResult.deliveryMode,
    providerCalled: sendResult.providerCalled,
    testModeApplied: sendResult.testModeApplied,
    effectiveRecipients: sendResult.effectiveRecipients,
    expectedTestRecipient: testRecipient,
    eventTypes
  };

  if (dryRunMode && sendResult.providerCalled) {
    throw new Error("Dry-run nao deveria chamar Locaweb");
  }

  if (!eventTypes.includes("DRY_RUN_CREATED")) {
    throw new Error("Evento DRY_RUN_CREATED ausente");
  }

  await fs.writeFile(path.join(artifactDir, "dispatch-create.json"), JSON.stringify(dispatch, null, 2));
  await fs.writeFile(path.join(artifactDir, "dispatch-send.json"), JSON.stringify(sendResult, null, 2));
  await fs.writeFile(path.join(artifactDir, "summary.json"), JSON.stringify(summary, null, 2));

  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
}

async function login() {
  const response = await fetch(`${apiBaseUrl}/api/v1/auth/token`, {
    method: "POST",
    headers: {
      "content-type": "application/json"
    },
    body: JSON.stringify({
      sub: "smoke-email-engine",
      email: testRecipient,
      tenantId: process.env.SMOKE_TENANT_ID ?? "tenant-smoke",
      workspaceId: process.env.SMOKE_WORKSPACE_ID ?? "workspace-smoke",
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
  const list = await fetchJson(`${apiBaseUrl}/api/v1/clients`, token);
  const existing = list.find((client) => client.document === "54067594000187");

  if (existing) {
    return existing;
  }

  return fetchJson(`${apiBaseUrl}/api/v1/clients`, token, {
    method: "POST",
    body: JSON.stringify({
      name: "Cliente Smoke Email",
      document: "54.067.594/0001-87",
      documentType: "CNPJ"
    })
  });
}

async function resolveConsultationId(token) {
  const candidate = await fetchJson(
    `${apiBaseUrl}/api/v1/consultations/${process.env.EMAIL_TEST_CONSULTATION_ID ?? "missing"}`,
    token
  ).catch(() => null);

  if (candidate?.id) {
    return candidate.id;
  }

  throw new Error("EMAIL_TEST_CONSULTATION_ID nao informado ou consulta inexistente");
}

async function createDryRunDispatch(token, clientId, consultationId) {
  return fetchJson(`${apiBaseUrl}/api/v1/email-dispatches/dry-run`, token, {
    method: "POST",
    body: JSON.stringify({
      clientId,
      consultationId,
      templateKey: "municipal_debts_found",
      includeAttachments: true
    })
  });
}

async function sendDispatch(token, dispatchId) {
  return fetchJson(`${apiBaseUrl}/api/v1/email-dispatches/${dispatchId}/send`, token, {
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

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
