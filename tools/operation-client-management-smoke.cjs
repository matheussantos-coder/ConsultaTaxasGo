const { existsSync, mkdirSync, writeFileSync } = require("node:fs");
const path = require("node:path");
const { Queue } = require("../apps/fiscal-worker/node_modules/bullmq");
const IORedis = require("../apps/fiscal-worker/node_modules/ioredis");

async function main() {
  const baseUrl = resolveBaseUrl();
  const now = new Date();
  const dateDir = now.toISOString().slice(0, 10);
  const timeDir = now.toISOString().slice(11, 19).replace(/:/g, "");
  const artifactDir = path.resolve(process.cwd(), "storage", "smokes", "operation-e2e", dateDir, timeDir);
  mkdirSync(artifactDir, { recursive: true });

  const login = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      username: process.env.ADMIN_AUTH_USERNAME,
      password: process.env.ADMIN_AUTH_PASSWORD
    })
  });
  if (!login.ok) {
    throw new Error(`AUTH_FAILED_${login.status}`);
  }
  const auth = await login.json();
  const token = auth.accessToken;

  const providers = await api(token, `${baseUrl}/api/v1/operation/providers`);
  const providerAccounts = [];
  const aparecida = providers.find((item) => item.code === "aparecida");
  const goiania = providers.find((item) => item.code === "goiania");
  if (aparecida && process.env.APARECIDA_TEST_DOCUMENT) {
    providerAccounts.push({
      providerCode: "aparecida",
      providerIdentifier: process.env.APARECIDA_TEST_DOCUMENT,
      identifierType: "cpf_cnpj",
      active: true
    });
  }
  if (goiania && process.env.GOIANIA_TEST_REGISTRATION) {
    providerAccounts.push({
      providerCode: "goiania",
      providerIdentifier: process.env.GOIANIA_TEST_REGISTRATION,
      identifierType: "inscricao_municipal",
      active: true
    });
  }

  const clientPayload = {
    name: `Smoke Operacao ${timeDir}`,
    document: process.env.APARECIDA_TEST_DOCUMENT ?? "11222333000181",
    documentType: "CNPJ",
    email: process.env.EMAIL_TEST_RECIPIENT ?? "teste@local",
    phone: "62999999999",
    active: true,
    receivesTaxEmails: true,
    contacts: [
      {
        name: "Smoke Financeiro",
        email: process.env.EMAIL_TEST_RECIPIENT ?? "teste@local",
        role: "FINANCE",
        isActive: true,
        receivesTaxEmails: true,
        isPrimary: true
      }
    ],
    providerAccounts
  };

  const clients = await api(token, `${baseUrl}/api/v1/operation/clients`);
  const normalizedDocument = normalizeDocument(clientPayload.document);
  let createdClient = clients.find((item) => normalizeDocument(item.document) === normalizedDocument) ?? null;
  if (!createdClient) {
    createdClient = await api(token, `${baseUrl}/api/v1/operation/clients`, {
      method: "POST",
      body: JSON.stringify(clientPayload)
    });
  } else {
    if (!createdClient.contacts?.some((item) => item.isActive && item.receivesTaxEmails)) {
      await api(token, `${baseUrl}/api/v1/operation/clients/${createdClient.id}/contacts`, {
        method: "POST",
        body: JSON.stringify(clientPayload.contacts[0])
      });
    }

    for (const account of providerAccounts) {
      if (!createdClient.providerAccounts?.some((item) => item.providerCode === account.providerCode && item.status === "ACTIVE")) {
        await api(token, `${baseUrl}/api/v1/operation/clients/${createdClient.id}/provider-accounts`, {
          method: "POST",
          body: JSON.stringify(account)
        });
      }
    }

    createdClient = await api(token, `${baseUrl}/api/v1/operation/clients/${createdClient.id}`);
  }

  const connection = new IORedis(resolveRedisUrl(), {
    maxRetriesPerRequest: null
  });
  const queue = new Queue(process.env.DAILY_BATCH_QUEUE_NAME ?? "daily-tax-batch", { connection });
  const batchJob = await queue.add(
    "daily-municipal-validation-manual",
    {
      trigger: "manual",
      dryRun: true,
      force: true
    },
    {
      jobId: `operation-e2e-${Date.now()}`
    }
  );

  let executions = [];
  for (let attempt = 0; attempt < 60; attempt += 1) {
    executions = await api(token, `${baseUrl}/api/v1/operation/executions?client=${encodeURIComponent(createdClient.name)}`);
    if (executions.length > 0 && executions.every((item) => ["SUCCESS", "PARTIAL_SUCCESS", "FAILED", "TIMEOUT", "BLOCKED"].includes(item.status))) {
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }

  const emailDispatches = await api(token, `${baseUrl}/api/v1/email-dispatches?clientId=${encodeURIComponent(createdClient.id)}`);
  const dailyResults = await api(token, `${baseUrl}/api/v1/operation/daily-results`);

  const summary = {
    clientId: createdClient.id,
    providersRequested: providerAccounts.map((item) => item.providerCode),
    batchJobId: batchJob.id,
    executionsFound: executions.length,
    emailDispatchesFound: emailDispatches.length,
    emailSentToTestRecipient: emailDispatches.some((item) => (item.dispatch?.metadata?.effectiveRecipients ?? []).includes(process.env.EMAIL_TEST_RECIPIENT)),
    dailyResultsFound: dailyResults.length
  };

  writeFileSync(path.join(artifactDir, "metadata.json"), JSON.stringify({ generatedAt: now.toISOString(), baseUrl }, null, 2));
  writeFileSync(path.join(artifactDir, "client-created.json"), JSON.stringify(createdClient, null, 2));
  writeFileSync(path.join(artifactDir, "provider-accounts.json"), JSON.stringify(providerAccounts, null, 2));
  writeFileSync(path.join(artifactDir, "batch-result.json"), JSON.stringify({ jobId: batchJob.id }, null, 2));
  writeFileSync(path.join(artifactDir, "email-dispatches.json"), JSON.stringify(emailDispatches, null, 2));
  writeFileSync(path.join(artifactDir, "daily-report.json"), JSON.stringify(dailyResults, null, 2));
  writeFileSync(path.join(artifactDir, "smoke-summary.json"), JSON.stringify(summary, null, 2));

  console.log(JSON.stringify({ artifactDir, ...summary }, null, 2));
  await safeClose(queue);
  connection.disconnect();
  if (!summary.executionsFound || !summary.emailSentToTestRecipient || !summary.dailyResultsFound) {
    process.exit(1);
  }
  process.exit(0);
}

function resolveRedisUrl() {
  const value = process.env.REDIS_URL ?? "redis://localhost:6379";
  if (existsSync("/.dockerenv")) {
    return value;
  }
  return value.includes("redis://redis:") ? value.replace("redis://redis:", "redis://localhost:") : value;
}

function resolveBaseUrl() {
  const value =
    process.env.INTERNAL_API_BASE_URL
    ?? process.env.API_BASE_URL
    ?? process.env.NEXT_PUBLIC_API_URL
    ?? "http://localhost:3001";

  if (existsSync("/.dockerenv")) {
    return value.replace("http://localhost:", "http://api:").replace("http://127.0.0.1:", "http://api:").replace(/\/$/, "");
  }

  return value.replace("http://api:", "http://localhost:").replace(/\/$/, "");
}

async function safeClose(queue) {
  await Promise.race([
    queue.close(),
    new Promise((resolve) => setTimeout(resolve, 1500))
  ]);
}

async function api(token, url, init = {}) {
  const response = await fetch(url, {
    ...init,
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
      ...(init.headers ?? {})
    }
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(typeof payload?.message === "string" ? payload.message : `API_ERROR_${response.status}`);
  }
  return payload;
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

function normalizeDocument(value) {
  return String(value ?? "").replace(/\D/g, "");
}
