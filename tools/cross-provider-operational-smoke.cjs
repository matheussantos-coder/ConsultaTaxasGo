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
const OUTPUT_ROOT = path.resolve(process.cwd(), "storage", "smokes", "cross-provider");

async function main() {
  loadDotEnv(path.resolve(process.cwd(), ".env"));

  if (!isEnabled(process.env.CROSS_PROVIDER_SMOKE_ENABLED)) {
    throw new Error("CROSS_PROVIDER_SMOKE_ENABLED must be true");
  }

  const timeoutMs = Number(process.env.CROSS_PROVIDER_SMOKE_TIMEOUT_MS || "240000");
  const pollIntervalMs = Number(process.env.CROSS_PROVIDER_SMOKE_POLL_INTERVAL_MS || "3000");
  const providers = String(process.env.CROSS_PROVIDER_SMOKE_PROVIDERS || "goiania,aparecida")
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);

  const providerConfigs = buildProviderConfigs(providers);
  const outputDir = buildOutputDir(new Date());
  await fs.mkdir(outputDir, { recursive: true });

  const metadata = {
    executedAt: new Date().toISOString(),
    apiBaseUrl: process.env.API_BASE_URL ?? "http://localhost:3001",
    timeoutMs,
    pollIntervalMs,
    providers: providerConfigs.map((item) => ({
      providerCode: item.providerCode,
      documentMasked: maskDocument(item.document)
    }))
  };
  await writeJson(path.join(outputDir, "metadata.json"), metadata);

  const token = await createDemoToken();
  const summaries = [];
  let failed = false;

  for (const config of providerConfigs) {
    let summary;
    try {
      summary = await runProviderSmoke({
        config,
        token,
        timeoutMs,
        pollIntervalMs,
        outputDir
      });
    } catch (error) {
      failed = true;
      summary = {
        providerCode: config.providerCode,
        documentMasked: maskDocument(config.document),
        success: false,
        error: error instanceof Error ? error.message : String(error),
        artifactsDir: outputDir
      };
      await writeJson(path.join(outputDir, `${config.providerCode}-failure.json`), summary);
    }

    summaries.push(summary);
  }

  const finalSummary = {
    executedAt: new Date().toISOString(),
    providersValidated: summaries.map((item) => item.providerCode),
    success: !failed,
    results: summaries
  };

  await writeJson(path.join(outputDir, "smoke-summary.json"), finalSummary);
  process.stdout.write(`${JSON.stringify(finalSummary, null, 2)}\n`);

  if (failed) {
    process.exitCode = 1;
  }
}

async function runProviderSmoke({ config, token, timeoutMs, pollIntervalMs, outputDir }) {
  const documentDigits = onlyDigits(config.document);
  const maskedDocument = maskDocument(config.document);
  const guideSnapshotBefore = config.providerCode === "aparecida"
    ? snapshotGuideArtifacts()
    : null;

  const createResult = await createConsultation({
    providerCode: config.providerCode,
    municipalRegistration: config.document,
    metadata: config.metadata,
    correlationId: `${config.providerCode}-cross-provider-smoke-${Date.now()}`
  });

  const consultationId = createResult.consultation.id;
  const createResponseMasked = sanitize(createResult.consultation, {
    rawDocument: config.document,
    documentDigits
  });
  await writeJson(
    path.join(outputDir, `${config.providerCode}-api-create-response.json`),
    createResponseMasked
  );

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

  await writeJson(
    path.join(outputDir, `${config.providerCode}-polling-events.json`),
    sanitize(pollingSnapshots, { rawDocument: config.document, documentDigits })
  );

  if (!finalConsultation) {
    throw new Error(
      `Consultation ${consultationId} for ${config.providerCode} did not reach terminal status within ${timeoutMs}ms`
    );
  }

  const rawPayloads = await getPayloads(consultationId, token);
  const finalConsultationMasked = sanitize(finalConsultation, {
    rawDocument: config.document,
    documentDigits
  });
  const rawPayloadsMasked = sanitize(rawPayloads, {
    rawDocument: config.document,
    documentDigits
  });
  const normalizedDebtsMasked = sanitize(finalConsultation.debts ?? [], {
    rawDocument: config.document,
    documentDigits
  });
  const executionEventsMasked = sanitize(finalConsultation.events ?? [], {
    rawDocument: config.document,
    documentDigits
  });

  await writeJson(path.join(outputDir, `${config.providerCode}-consultation-final.json`), finalConsultationMasked);
  await writeJson(path.join(outputDir, `${config.providerCode}-normalized-debts.json`), normalizedDebtsMasked);
  await writeJson(path.join(outputDir, `${config.providerCode}-raw-payloads.json`), rawPayloadsMasked);
  await writeJson(path.join(outputDir, `${config.providerCode}-execution-events.json`), executionEventsMasked);

  const summary = buildSummary({
    consultation: finalConsultation,
    payloads: rawPayloads,
    outputDir,
    providerCode: config.providerCode,
    maskedDocument,
    guideSnapshotBefore
  });

  assertSmoke(summary);
  return sanitize(summary, { rawDocument: config.document, documentDigits });
}

function buildProviderConfigs(providers) {
  return providers.map((providerCode) => {
    if (providerCode === "aparecida") {
      const document = String(process.env.APARECIDA_TEST_DOCUMENT || "").trim();
      if (!document) {
        throw new Error("APARECIDA_TEST_DOCUMENT is required for cross-provider smoke");
      }

      return {
        providerCode,
        document,
        metadata: {
          source: "cross-provider-smoke",
          guideGeneration: false
        }
      };
    }

    if (providerCode === "goiania") {
      const document = String(process.env.GOIANIA_TEST_REGISTRATION || "").trim();
      if (!document) {
        throw new Error("GOIANIA_TEST_REGISTRATION is required for cross-provider smoke");
      }

      return {
        providerCode,
        document,
        metadata: {
          source: "cross-provider-smoke",
          goianiaFlowMode: "portaltributos",
          safeReconMode: true,
          safeDownloadMode: true,
          safePdfMode: true,
          allowFinalEmission: false,
          enableSafeReplay: false
        }
      };
    }

    throw new Error(`Unsupported provider ${providerCode}`);
  });
}

function buildSummary({ consultation, payloads, outputDir, providerCode, maskedDocument, guideSnapshotBefore }) {
  const eventTypes = Array.isArray(consultation.events) ? consultation.events.map((item) => item.type) : [];
  const requestPayload = payloads.find((item) => item.payloadType === "REQUEST") ?? null;
  const responsePayload = payloads.find((item) => item.payloadType === "RESPONSE") ?? null;
  const providerPayload = responsePayload?.payloadJson ?? {};
  const logicalStatus = String(consultation.metadata?.logicalStatus ?? consultation.metadata?.reason ?? "");
  const jobEvent = (consultation.events ?? []).find((item) => item.type === "JOB_ENQUEUED") ?? null;
  const jobId = typeof jobEvent?.metadata?.jobId === "string" ? jobEvent.metadata.jobId : null;
  const operationalEvents = (consultation.events ?? [])
    .filter((item) => item.type === "PROTOCOL_STEP_CAPTURED")
    .map((item) => item.metadata?.operationalEvent)
    .filter(Boolean);

  const guideSnapshotAfter = providerCode === "aparecida" ? snapshotGuideArtifacts() : null;
  const guideArtifactsCreated = providerCode === "aparecida"
    ? hasNewGuideArtifacts(guideSnapshotBefore, guideSnapshotAfter)
    : false;
  const guideGenerationCalled = providerCode === "aparecida"
    ? eventTypes.some((type) => /PDF|DUAM|EMISSION|HTML_DUAM|GUIDE/i.test(type)) || guideArtifactsCreated
    : false;

  return {
    executedAt: new Date().toISOString(),
    providerCode,
    success: true,
    documentMasked: maskedDocument,
    consultationId: consultation.id,
    jobId,
    finalStatus: consultation.status,
    responseProvider: providerPayload.provider ?? null,
    debtsReturned: Array.isArray(providerPayload.debts) ? providerPayload.debts.length : 0,
    normalizedDebtCount: Array.isArray(consultation.debts) ? consultation.debts.length : 0,
    rawPayloadRequest: Boolean(requestPayload),
    rawPayloadResponse: Boolean(responsePayload),
    executionEvents: eventTypes,
    executionEventsCount: eventTypes.length,
    operationalEvents,
    workerProcessed: eventTypes.includes("PROCESSING_STARTED") && eventTypes.includes("PROVIDER_EXECUTION_STARTED"),
    logicalStatus,
    partial: consultation.status === "PARTIAL_SUCCESS",
    guideGenerationCalled,
    guideArtifactsCreated,
    artifactsDir: outputDir
  };
}

function assertSmoke(summary) {
  if (!summary.consultationId) {
    throw new Error(`Consultation ID missing for ${summary.providerCode}`);
  }
  if (!summary.jobId) {
    throw new Error(`Job ID missing from JOB_ENQUEUED event for ${summary.providerCode}`);
  }
  if (!["SUCCESS", "PARTIAL_SUCCESS"].includes(summary.finalStatus)) {
    throw new Error(`Unexpected terminal status ${summary.finalStatus} for ${summary.providerCode}`);
  }
  if (!summary.rawPayloadRequest) {
    throw new Error(`Request raw payload not persisted for ${summary.providerCode}`);
  }
  if (!summary.rawPayloadResponse) {
    throw new Error(`Response raw payload not persisted for ${summary.providerCode}`);
  }
  if (!summary.workerProcessed) {
    throw new Error(`Worker processing events not detected for ${summary.providerCode}`);
  }
  if (summary.responseProvider !== summary.providerCode) {
    throw new Error(`Unexpected response provider ${summary.responseProvider} for ${summary.providerCode}`);
  }
  if (!summary.executionEvents.includes("CONSULTATION_COMPLETED")) {
    throw new Error(`CONSULTATION_COMPLETED event missing for ${summary.providerCode}`);
  }
  if (summary.providerCode === "aparecida" && summary.guideGenerationCalled) {
    throw new Error("Guide generation appears to have been called in the Aparecida standard flow");
  }
}

function snapshotGuideArtifacts() {
  const root = path.resolve(process.cwd(), "storage", "guides", "aparecida");
  if (!fsSync.existsSync(root)) {
    return [];
  }

  return walkFiles(root).map((filePath) => {
    const stat = fsSync.statSync(filePath);
    return {
      relativePath: path.relative(root, filePath),
      size: stat.size,
      mtimeMs: stat.mtimeMs
    };
  });
}

function hasNewGuideArtifacts(before, after) {
  const known = new Set((before ?? []).map((item) => `${item.relativePath}:${item.size}:${item.mtimeMs}`));
  return (after ?? []).some((item) => !known.has(`${item.relativePath}:${item.size}:${item.mtimeMs}`));
}

function walkFiles(root) {
  const output = [];
  const pending = [root];

  while (pending.length) {
    const current = pending.pop();
    for (const entry of fsSync.readdirSync(current, { withFileTypes: true })) {
      const target = path.join(current, entry.name);
      if (entry.isDirectory()) {
        pending.push(target);
        continue;
      }
      output.push(target);
    }
  }

  return output.sort();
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
    if (
      lower.includes("token")
      || lower.includes("authorization")
      || lower.includes("cookie")
      || lower.includes("signature")
    ) {
      return "***";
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
  result = result.replace(/"accessToken":"[^"]+"/g, "\"accessToken\":\"***\"");
  result = result.replace(/"x-auth-token":"[^"]+"/gi, "\"x-auth-token\":\"***\"");
  result = result.replace(/"x-request-signature":"[^"]+"/gi, "\"x-request-signature\":\"***\"");
  result = result.replace(/"cookie":"[^"]+"/gi, "\"cookie\":\"***\"");
  return result;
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
  console.error(`[cross-provider-operational-smoke] ${error instanceof Error ? error.stack || error.message : error}`);
  process.exitCode = 1;
});
