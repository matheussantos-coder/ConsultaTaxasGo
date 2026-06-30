const fs = require("node:fs/promises");
const fsSync = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const {
  createConsultation,
  createDemoToken,
  getConsultation,
  getEvidences,
  getPayloads,
  sleep
} = require("../tests/helpers/fase02-test-utils.cjs");

const TERMINAL_STATUSES = new Set(["SUCCESS", "PARTIAL_SUCCESS", "FAILED", "BLOCKED", "TIMEOUT"]);
const OUTPUT_ROOT = path.resolve(process.cwd(), "storage", "smokes", "goiania");

async function main() {
  loadDotEnv(path.resolve(process.cwd(), ".env"));

  const registration = String(process.env.GOIANIA_TEST_REGISTRATION || "").trim();
  if (!registration) {
    throw new Error("GOIANIA_TEST_REGISTRATION is required");
  }

  const timeoutMs = Number(process.env.GOIANIA_OPERATIONAL_SMOKE_TIMEOUT_MS || "420000");
  const pollIntervalMs = Number(process.env.GOIANIA_OPERATIONAL_SMOKE_POLL_INTERVAL_MS || "5000");
  const outputDir = buildOutputDir(new Date());
  await fs.mkdir(outputDir, { recursive: true });

  const metadata = {
    executedAt: new Date().toISOString(),
    providerCode: "goiania",
    documentMasked: maskDocument(registration),
    timeoutMs,
    pollIntervalMs,
    apiBaseUrl: process.env.API_BASE_URL ?? "http://localhost:3001"
  };
  await writeJson(path.join(outputDir, "metadata.json"), metadata);

  const token = await createDemoToken();
  const createResult = await createConsultation({
    providerCode: "goiania",
    municipalRegistration: registration,
    metadata: {
      source: "goiania-operational-smoke",
      goianiaFlowMode: "portaltributos",
      goianiaDueDateMode: "real_execution",
      safeReconMode: true,
      safeDownloadMode: false,
      safePdfMode: false,
      allowFinalEmission: true,
      allowRealPdfCapture: true,
      enableSafeReplay: false
    },
    correlationId: `goiania-operational-smoke-${Date.now()}`
  });

  const consultationId = createResult.consultation.id;
  await writeJson(path.join(outputDir, "api-create-response.json"), sanitize(createResult.consultation, registration));

  const pollingSnapshots = [];
  const startedAt = Date.now();
  let finalConsultation = null;

  while (Date.now() - startedAt <= timeoutMs) {
    const consultation = await getConsultation(consultationId, token);
    pollingSnapshots.push({
      capturedAt: new Date().toISOString(),
      consultationId,
      status: consultation.status,
      retryCount: consultation.retryCount,
      eventsCount: Array.isArray(consultation.events) ? consultation.events.length : 0,
      debtsCount: Array.isArray(consultation.debts) ? consultation.debts.length : 0
    });

    if (TERMINAL_STATUSES.has(consultation.status)) {
      finalConsultation = consultation;
      break;
    }

    await sleep(pollIntervalMs);
  }

  if (!finalConsultation) {
    throw new Error(`Consultation ${consultationId} did not reach terminal status within ${timeoutMs}ms`);
  }

  const payloads = await getPayloads(consultationId, token);
  const evidences = await getEvidences(consultationId, token);
  const executionEvents = Array.isArray(finalConsultation.events) ? finalConsultation.events : [];
  const requestPayload = payloads.find((item) => item.payloadType === "REQUEST") ?? null;
  const responsePayload = payloads.find((item) => item.payloadType === "RESPONSE") ?? null;
  const evidenceValidation = await validateEvidenceArtifacts(evidences);

  await writeJson(path.join(outputDir, "polling-events.json"), sanitize(pollingSnapshots, registration));
  await writeJson(path.join(outputDir, "consultation-final.json"), sanitize(finalConsultation, registration));
  await writeJson(path.join(outputDir, "raw-payloads.json"), sanitize(payloads, registration));
  await writeJson(path.join(outputDir, "execution-events.json"), sanitize(executionEvents, registration));
  await writeJson(path.join(outputDir, "normalized-debts.json"), sanitize(finalConsultation.debts ?? [], registration));
  await writeJson(path.join(outputDir, "evidences.json"), sanitize(evidences, registration));
  await writeJson(path.join(outputDir, "evidence-validation.json"), evidenceValidation);

  const summary = buildSummary({
    consultation: finalConsultation,
    payloads,
    evidences,
    executionEvents,
    evidenceValidation,
    outputDir,
    registration,
    durationMs: Date.now() - startedAt
  });
  await writeJson(path.join(outputDir, "smoke-summary.json"), summary);

  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);

  if (!summary.success) {
    process.exitCode = 1;
  }
}

function buildSummary(input) {
  const jobEvent = input.executionEvents.find((item) => item.type === "JOB_ENQUEUED") ?? null;
  const timeoutEvents = input.executionEvents.filter((item) => item.type === "CONSULTATION_TIMEOUT");
  const requestPayload = input.payloads.find((item) => item.payloadType === "REQUEST") ?? null;
  const responsePayload = input.payloads.find((item) => item.payloadType === "RESPONSE") ?? null;
  const evidenceTypes = input.evidences.map((item) => item.evidenceType);
  const finalStatus = String(input.consultation.status || "");
  const success =
    ["SUCCESS", "PARTIAL_SUCCESS"].includes(finalStatus)
    && Boolean(jobEvent)
    && Boolean(requestPayload)
    && Boolean(responsePayload)
    && timeoutEvents.length === 0;

  return sanitize({
    executedAt: new Date().toISOString(),
    providerCode: "goiania",
    success,
    consultationId: input.consultation.id,
    jobId: typeof jobEvent?.metadata?.jobId === "string" ? jobEvent.metadata.jobId : null,
    finalStatus,
    retryCount: input.consultation.retryCount,
    durationMs: input.durationMs,
    debtsReturned: Array.isArray(responsePayload?.payloadJson?.debts) ? responsePayload.payloadJson.debts.length : 0,
    normalizedDebtCount: Array.isArray(input.consultation.debts) ? input.consultation.debts.length : 0,
    rawPayloadRequest: Boolean(requestPayload),
    rawPayloadResponse: Boolean(responsePayload),
    workerProcessed:
      input.executionEvents.some((item) => item.type === "PROCESSING_STARTED")
      && input.executionEvents.some((item) => item.type === "PROVIDER_EXECUTION_STARTED"),
    timeoutEvents: timeoutEvents.map((item) => ({
      createdAt: item.createdAt,
      message: item.message,
      metadata: item.metadata
    })),
    evidenceCounts: countBy(evidenceTypes),
    pdfValidation: input.evidenceValidation.pdf,
    htmlValidation: input.evidenceValidation.html,
    outputDir: input.outputDir
  }, input.registration);
}

async function validateEvidenceArtifacts(evidences) {
  const result = {
    pdf: {
      captured: 0,
      valid: 0,
      invalid: 0,
      missing: 0
    },
    html: {
      captured: 0,
      valid: 0,
      invalid: 0,
      missing: 0
    }
  };

  for (const evidence of evidences) {
    const relativePath = evidence.filePath;
    if (typeof relativePath !== "string" || !relativePath.trim()) {
      continue;
    }

    if (evidence.evidenceType === "PDF_CAPTURED") {
      result.pdf.captured += 1;
      const artifact = await readEvidenceArtifact(relativePath);
      if (!artifact) {
        result.pdf.missing += 1;
        continue;
      }
      if (artifact.subarray(0, 4).toString("utf8") === "%PDF") {
        result.pdf.valid += 1;
      } else {
        result.pdf.invalid += 1;
      }
    }

    if (evidence.evidenceType === "HTML_DUAM_CAPTURED") {
      result.html.captured += 1;
      const artifact = await readEvidenceArtifact(relativePath, "utf8");
      if (!artifact) {
        result.html.missing += 1;
        continue;
      }
      if (/<html[\s>]/i.test(artifact) || /<!doctype html/i.test(artifact)) {
        result.html.valid += 1;
      } else {
        result.html.invalid += 1;
      }
    }
  }

  return result;
}

async function readEvidenceArtifact(relativePath, encoding = null) {
  const localPath = path.resolve(process.cwd(), "storage", "evidences", "goiania", relativePath);
  if (fsSync.existsSync(localPath)) {
    return encoding ? fs.readFile(localPath, encoding) : fs.readFile(localPath);
  }

  const containerPath = `/app/storage/evidences/goiania/${relativePath}`;
  if (encoding === "utf8") {
    const result = spawnSync("docker", ["exec", "fiscal-worker", "cat", containerPath], {
      encoding: "utf8"
    });
    return result.status === 0 ? result.stdout : null;
  }

  const result = spawnSync("docker", ["exec", "fiscal-worker", "sh", "-lc", `cat '${containerPath}'`], {
    encoding: null
  });
  return result.status === 0 ? Buffer.from(result.stdout) : null;
}

function countBy(values) {
  return values.reduce((acc, value) => {
    acc[value] = (acc[value] ?? 0) + 1;
    return acc;
  }, {});
}

function sanitize(value, registration) {
  if (value == null) {
    return value;
  }
  if (typeof value === "string") {
    return sanitizeString(value, registration);
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitize(item, registration));
  }
  if (typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, innerValue]) => [key, sanitize(innerValue, registration)]));
  }
  return value;
}

function sanitizeString(value, registration) {
  let result = String(value);
  const digits = onlyDigits(registration);
  result = result.split(registration).join(maskDocument(registration));
  result = result.split(digits).join(maskDocument(registration));
  result = result.replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer ***");
  result = result.replace(/"accessToken":"[^"]+"/g, "\"accessToken\":\"***\"");
  result = result.replace(/"cookie":"[^"]+"/gi, "\"cookie\":\"***\"");
  return result;
}

function onlyDigits(value) {
  return String(value || "").replace(/\D/g, "");
}

function maskDocument(value) {
  const digits = onlyDigits(value);
  if (digits.length > 4) {
    return `${digits.slice(0, 2)}***${digits.slice(-2)}`;
  }
  return "***";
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
  for (const line of fsSync.readFileSync(filePath, "utf8").split(/\r?\n/)) {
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
  console.error(`[goiania-operational-smoke] ${error instanceof Error ? error.stack || error.message : error}`);
  process.exitCode = 1;
});
