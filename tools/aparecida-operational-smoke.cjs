const fs = require("node:fs/promises");
const fsSync = require("node:fs");
const path = require("node:path");

const {
  createConsultation,
  createDemoToken,
  getConsultation,
  getPayloads,
  sleep
} = require("../tests/helpers/fase02-test-utils.cjs");

const TERMINAL_STATUSES = new Set(["SUCCESS", "PARTIAL_SUCCESS", "FAILED", "BLOCKED", "TIMEOUT"]);
const OUTPUT_ROOT = path.resolve(process.cwd(), "storage", "smokes", "aparecida");

async function main() {
  loadDotEnv(path.resolve(process.cwd(), ".env"));

  if (!isEnabled(process.env.APARECIDA_OPERATIONAL_SMOKE_ENABLED)) {
    throw new Error("APARECIDA_OPERATIONAL_SMOKE_ENABLED must be true");
  }

  const rawDocument = String(process.env.APARECIDA_TEST_DOCUMENT || "").trim();
  if (!rawDocument) {
    throw new Error("APARECIDA_TEST_DOCUMENT is required");
  }

  const timeoutMs = Number(process.env.APARECIDA_OPERATIONAL_SMOKE_TIMEOUT_MS || "180000");
  const pollIntervalMs = Number(process.env.APARECIDA_OPERATIONAL_SMOKE_POLL_INTERVAL_MS || "3000");
  const documentDigits = onlyDigits(rawDocument);
  const maskedDocument = maskDocument(rawDocument);
  const outputDir = buildOutputDir(new Date());

  await fs.mkdir(outputDir, { recursive: true });

  const metadata = {
    executedAt: new Date().toISOString(),
    apiBaseUrl: process.env.API_BASE_URL ?? "http://localhost:3001",
    providerCode: "aparecida",
    documentMasked: maskedDocument,
    timeoutMs,
    pollIntervalMs,
    requestMetadata: {
      source: "operational-smoke",
      guideGeneration: false
    }
  };
  await writeJson(path.join(outputDir, "metadata.json"), metadata);

  const token = await createDemoToken();
  const createResult = await createConsultation({
    providerCode: "aparecida",
    municipalRegistration: rawDocument,
    metadata: {
      source: "operational-smoke",
      guideGeneration: false
    },
    correlationId: `aparecida-operational-smoke-${Date.now()}`
  });

  const consultationId = createResult.consultation.id;
  const createResponseMasked = sanitize(createResult.consultation, { rawDocument, documentDigits });
  await writeJson(path.join(outputDir, "api-create-response.json"), createResponseMasked);

  const pollingSnapshots = [];
  const startedAt = Date.now();
  let finalConsultation = null;

  while (Date.now() - startedAt <= timeoutMs) {
    const consultation = await getConsultation(consultationId, token);
    pollingSnapshots.push(summarizePollingSnapshot(consultation));

    if (TERMINAL_STATUSES.has(consultation.status)) {
      finalConsultation = consultation;
      break;
    }

    await sleep(pollIntervalMs);
  }

  await writeJson(path.join(outputDir, "polling-events.json"), sanitize(pollingSnapshots, {
    rawDocument,
    documentDigits
  }));

  if (!finalConsultation) {
    throw new Error(`Consultation ${consultationId} did not reach terminal status within ${timeoutMs}ms`);
  }

  const rawPayloads = await getPayloads(consultationId, token);
  const finalConsultationMasked = sanitize(finalConsultation, { rawDocument, documentDigits });
  const rawPayloadsMasked = sanitize(rawPayloads, { rawDocument, documentDigits });
  const normalizedDebtsMasked = sanitize(finalConsultation.debts ?? [], { rawDocument, documentDigits });
  const executionEventsMasked = sanitize(finalConsultation.events ?? [], { rawDocument, documentDigits });

  await writeJson(path.join(outputDir, "consultation-final.json"), finalConsultationMasked);
  await writeJson(path.join(outputDir, "normalized-debts.json"), normalizedDebtsMasked);
  await writeJson(path.join(outputDir, "raw-payloads.json"), rawPayloadsMasked);
  await writeJson(path.join(outputDir, "execution-events.json"), executionEventsMasked);

  const summary = buildSummary({
    consultation: finalConsultation,
    payloads: rawPayloads,
    maskedDocument,
    outputDir
  });

  await writeJson(path.join(outputDir, "smoke-summary.json"), sanitize(summary, {
    rawDocument,
    documentDigits
  }));

  assertSmoke(summary);

  process.stdout.write(JSON.stringify(sanitize(summary, { rawDocument, documentDigits }), null, 2));
}

function buildSummary({ consultation, payloads, maskedDocument, outputDir }) {
  const eventTypes = Array.isArray(consultation.events) ? consultation.events.map((item) => item.type) : [];
  const requestPayload = payloads.find((item) => item.payloadType === "REQUEST") ?? null;
  const responsePayload = payloads.find((item) => item.payloadType === "RESPONSE") ?? null;
  const jobEvent = (consultation.events ?? []).find((item) => item.type === "JOB_ENQUEUED") ?? null;
  const jobId = typeof jobEvent?.metadata?.jobId === "string" ? jobEvent.metadata.jobId : null;
  const providerPayload = responsePayload?.payloadJson ?? {};
  const logicalStatus = String(consultation.metadata?.logicalStatus ?? "");
  const guideEvents = eventTypes.filter((type) =>
    /PDF|DUAM|EMISSION|HTML_DUAM|GUIDE/i.test(type)
  );
  const hasGuideArtifacts = Array.isArray(consultation.evidences) && consultation.evidences.length > 0;

  return {
    executedAt: new Date().toISOString(),
    provider: consultation.providerCode,
    documentMasked: maskedDocument,
    consultationId: consultation.id,
    jobId,
    finalStatus: consultation.status,
    debtsReturned: Array.isArray(providerPayload.debts) ? providerPayload.debts.length : null,
    normalizedDebtCount: Array.isArray(consultation.debts) ? consultation.debts.length : 0,
    rawPayloadRequest: Boolean(requestPayload),
    rawPayloadResponse: Boolean(responsePayload),
    executionEvents: eventTypes,
    executionEventsCount: eventTypes.length,
    workerProcessed: eventTypes.includes("PROCESSING_STARTED") && eventTypes.includes("PROVIDER_EXECUTION_STARTED"),
    providerPayloadCode: providerPayload.provider ?? null,
    logicalStatus,
    noOpenDebtsEquivalent: logicalStatus === "no_open_debts" || consultation.metadata?.reason === "no_open_debts",
    guideGenerationCalled: guideEvents.length > 0 || hasGuideArtifacts,
    artifactsDir: outputDir
  };
}

function assertSmoke(summary) {
  if (summary.provider !== "aparecida") {
    throw new Error(`Unexpected provider ${summary.provider}`);
  }
  if (!summary.consultationId) {
    throw new Error("Consultation ID missing");
  }
  if (!summary.jobId) {
    throw new Error("Job ID missing from JOB_ENQUEUED event metadata");
  }
  if (!["SUCCESS", "PARTIAL_SUCCESS"].includes(summary.finalStatus)) {
    throw new Error(`Unexpected terminal status ${summary.finalStatus}`);
  }
  if (!summary.rawPayloadRequest) {
    throw new Error("Request raw payload not persisted");
  }
  if (!summary.rawPayloadResponse) {
    throw new Error("Response raw payload not persisted");
  }
  if (!summary.workerProcessed) {
    throw new Error("Worker processing events were not detected");
  }
  if (summary.providerPayloadCode !== "aparecida") {
    throw new Error(`Unexpected provider payload code ${summary.providerPayloadCode}`);
  }
  if (summary.guideGenerationCalled) {
    throw new Error("Guide generation appears to have been called in the standard flow");
  }
}

function summarizePollingSnapshot(consultation) {
  return {
    capturedAt: new Date().toISOString(),
    consultationId: consultation.id,
    status: consultation.status,
    retryCount: consultation.retryCount,
    eventsCount: Array.isArray(consultation.events) ? consultation.events.length : 0,
    debtsCount: Array.isArray(consultation.debts) ? consultation.debts.length : 0
  };
}

function sanitize(value, context) {
  if (value == null) {
    return value;
  }

  if (typeof value === "string") {
    return sanitizeString(value, context);
  }

  if (Array.isArray(value)) {
    return value.map((item) => sanitize(item, context));
  }

  if (typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, innerValue]) => [key, sanitizeByKey(key, innerValue, context)])
    );
  }

  return value;
}

function sanitizeByKey(key, value, context) {
  if (typeof value === "string") {
    const lower = key.toLowerCase();
    if (lower.includes("token") || lower.includes("authorization") || lower.includes("cookie") || lower.includes("signature")) {
      return maskSecret(value);
    }
  }

  return sanitize(value, context);
}

function sanitizeString(value, context) {
  let result = value;
  if (context.rawDocument) {
    result = result.split(context.rawDocument).join(maskDocument(context.rawDocument));
  }
  if (context.documentDigits) {
    result = result.split(context.documentDigits).join(maskDocument(context.documentDigits));
  }

  result = result.replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer ***");
  result = result.replace(/"accessToken":"[^"]+"/g, '"accessToken":"***"');
  result = result.replace(/"x-auth-token":"[^"]+"/gi, '"x-auth-token":"***"');
  result = result.replace(/"x-request-signature":"[^"]+"/gi, '"x-request-signature":"***"');
  result = result.replace(/"cookie":"[^"]+"/gi, '"cookie":"***"');
  return result;
}

function maskSecret(value) {
  if (!value) {
    return value;
  }
  return "***";
}

function onlyDigits(value) {
  return String(value || "").replace(/\D/g, "");
}

function maskDocument(value) {
  const digits = onlyDigits(value);
  if (digits.length === 14) {
    return `${digits.slice(0, 2)}.***.***/****-${digits.slice(-2)}`;
  }
  if (digits.length > 4) {
    return `${digits.slice(0, 2)}***${digits.slice(-2)}`;
  }
  return "***";
}

function isEnabled(value) {
  return String(value || "").trim().toLowerCase() === "true";
}

function buildOutputDir(now) {
  const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const time = `${String(now.getHours()).padStart(2, "0")}${String(now.getMinutes()).padStart(2, "0")}${String(now.getSeconds()).padStart(2, "0")}`;
  return path.join(OUTPUT_ROOT, date, time);
}

async function writeJson(filePath, payload) {
  await fs.writeFile(filePath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
}

function loadDotEnv(filePath) {
  if (!fsSync.existsSync(filePath)) {
    return;
  }

  const lines = fsSync.readFileSync(filePath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }
    const separatorIndex = trimmed.indexOf("=");
    if (separatorIndex === -1) {
      continue;
    }
    const key = trimmed.slice(0, separatorIndex).trim();
    const value = trimmed.slice(separatorIndex + 1).trim();
    if (!(key in process.env)) {
      process.env[key] = value;
    }
  }
}

main().catch((error) => {
  console.error(`[aparecida-operational-smoke] ${error instanceof Error ? error.stack || error.message : error}`);
  process.exitCode = 1;
});
