const { mkdirSync, writeFileSync, existsSync } = require("node:fs");
const path = require("node:path");
const { PrismaClient } = require("@prisma/client");
const { Queue } = require(resolveModule("bullmq"));
const IORedis = require(resolveModule("ioredis"));

const RUN_BATCH_ID = process.argv[2] || "2026-06-27-b08ac909";
const DATE_KEY = process.argv[3] || "2026-06-27";
const TOP_LIMIT = Number(process.env.DLQ_ANALYSIS_TOP_LIMIT ?? "20");

async function main() {
  const connection = new IORedis(resolveRedisUrl(), {
    maxRetriesPerRequest: null
  });
  const queue = new Queue("consultations-dlq", { connection });
  const prisma = new PrismaClient();

  try {
    const jobs = await queue.getJobs(["waiting", "active", "delayed", "failed", "completed"], 0, 2000, true);
    const consultationIds = [...new Set(
      jobs
        .map((job) => asRecord(job.data).consultationId)
        .filter((value) => typeof value === "string" && value.trim())
    )];

    const consultations = consultationIds.length
      ? await prisma.consultation.findMany({
          where: {
            id: { in: consultationIds }
          },
          select: {
            id: true,
            status: true,
            startedAt: true,
            errorMessage: true,
            dlqReason: true,
            metadata: true,
            provider: {
              select: {
                code: true
              }
            }
          }
        })
      : [];

    const consultationMap = new Map(consultations.map((item) => [item.id, item]));
    const groups = new Map();
    const items = [];

    for (const job of jobs) {
      const payload = asRecord(job.data);
      const metadata = asRecord(payload.metadata);
      const consultationId = asString(payload.consultationId);
      const consultation = consultationId ? consultationMap.get(consultationId) : null;
      const consultationMetadata = asRecord(consultation?.metadata);
      const dailyBatch = asRecord(consultationMetadata.dailyBatch);
      const batchId = firstString(
        asString(payload.batchId),
        asString(metadata.batchId),
        asString(consultationMetadata.batchId),
        asString(dailyBatch.batchId)
      );
      const runId = firstString(
        asString(payload.runId),
        asString(metadata.runId),
        asString(consultationMetadata.runId),
        asString(consultationMetadata.dailyRunId),
        asString(dailyBatch.runId),
        asString(dailyBatch.dailyRunId)
      );
      const providerCode = firstString(
        asString(payload.providerCode),
        asString(consultation?.provider?.code)
      ) ?? "unknown";
      const errorMessage = firstString(
        asString(payload.reason),
        asString(consultation?.dlqReason),
        asString(consultation?.errorMessage)
      );
      const normalizedMessage = normalizeMessage(errorMessage);
      const errorCode = inferErrorCode(payload, metadata, consultation);
      const errorName = inferErrorName(payload, metadata, consultation);
      const status = firstString(
        asString(metadata.status),
        asString(consultation?.status)
      ) ?? "unknown";
      const hasStartedAt = Boolean(consultation?.startedAt);
      const queueState = await job.getState();

      const item = {
        jobId: String(job.id ?? ""),
        queueState,
        consultationId,
        providerCode,
        errorCode,
        errorName,
        message: errorMessage,
        normalizedMessage,
        status,
        hasStartedAt,
        batchId,
        runId
      };
      items.push(item);

      const groupKey = [
        providerCode,
        errorCode ?? "-",
        errorName ?? "-",
        normalizedMessage ?? "-",
        status,
        hasStartedAt ? "started" : "not_started",
        batchId ?? "-",
        runId ?? "-"
      ].join("||");

      const current = groups.get(groupKey) ?? {
        providerCode,
        errorCode,
        errorName,
        normalizedMessage,
        status,
        hasStartedAt,
        batchId,
        runId,
        count: 0,
        queueStates: {},
        examples: []
      };
      current.count += 1;
      current.queueStates[queueState] = (current.queueStates[queueState] ?? 0) + 1;
      if (current.examples.length < 5) {
        current.examples.push({
          consultationId,
          message: errorMessage,
          jobId: String(job.id ?? "")
        });
      }
      groups.set(groupKey, current);
    }

    const grouped = [...groups.values()].sort((a, b) => b.count - a.count);
    const fromCurrentRun = items.filter((item) => item.batchId === RUN_BATCH_ID).length;
    const fromOtherRuns = items.filter((item) => item.batchId && item.batchId !== RUN_BATCH_ID).length;
    const withoutBatchId = items.filter((item) => !item.batchId).length;

    const summary = {
      generatedAt: new Date().toISOString(),
      batchId: RUN_BATCH_ID,
      dateKey: DATE_KEY,
      queueName: "consultations-dlq",
      totalJobs: items.length,
      fromCurrentRun,
      fromOtherRuns,
      withoutBatchId,
      currentBatchTotal: fromCurrentRun,
      historicalTotal: fromOtherRuns,
      withoutBatchIdTotal: withoutBatchId,
      topGroups: grouped.slice(0, TOP_LIMIT),
      allGroups: grouped
    };

    const outDir = path.resolve(process.cwd(), "storage", "reports", "daily", DATE_KEY, RUN_BATCH_ID);
    mkdirSync(outDir, { recursive: true });
    const outPath = path.join(outDir, "consultations-dlq-analysis.json");
    writeFileSync(outPath, `${JSON.stringify(summary, null, 2)}\n`, "utf8");

    console.log(JSON.stringify({
      outPath,
      totalJobs: summary.totalJobs,
      fromCurrentRun,
      fromOtherRuns,
      withoutBatchId,
      currentBatchTotal: fromCurrentRun,
      historicalTotal: fromOtherRuns,
      withoutBatchIdTotal: withoutBatchId,
      topGroups: summary.topGroups
    }, null, 2));
  } finally {
    await safeClose(queue);
    connection.disconnect();
    await prisma.$disconnect();
  }
}

function asRecord(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function asString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function firstString(...values) {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }
  return null;
}

function inferErrorCode(payload, metadata, consultation) {
  const direct = firstString(
    asString(payload.errorCode),
    asString(metadata.errorCode),
    asString(asRecord(metadata.error).code),
    extractTimeoutCode(consultation?.errorMessage),
    extractTimeoutCode(payload.reason)
  );
  return direct;
}

function inferErrorName(payload, metadata, consultation) {
  return firstString(
    asString(payload.errorName),
    asString(metadata.errorName),
    asString(asRecord(metadata.error).name),
    classifyErrorName(consultation?.errorMessage ?? payload.reason)
  );
}

function extractTimeoutCode(message) {
  if (typeof message !== "string") {
    return null;
  }
  if (message.includes("Execution timed out after")) {
    return "EXECUTION_TIMEOUT";
  }
  if (message.includes("STALE_NON_TERMINAL")) {
    return "STALE_NON_TERMINAL";
  }
  return null;
}

function classifyErrorName(message) {
  const text = String(message ?? "").toLowerCase();
  if (!text) {
    return null;
  }
  if (text.includes("timeout")) {
    return "TimeoutError";
  }
  if (text.includes("captcha")) {
    return "CaptchaError";
  }
  if (text.includes("selector")) {
    return "SelectorError";
  }
  if (text.includes("lock")) {
    return "LockError";
  }
  return "UnknownError";
}

function normalizeMessage(message) {
  const text = String(message ?? "").toLowerCase().trim();
  if (!text) {
    return null;
  }

  return text
    .replace(/\b[0-9a-f]{8}-[0-9a-f-]{27,}\b/g, "<uuid>")
    .replace(/\b\d{4,}\b/g, "<n>")
    .replace(/\s+/g, " ")
    .slice(0, 220);
}

function resolveRedisUrl() {
  const value = process.env.REDIS_URL ?? "redis://localhost:6379";
  if (existsSync("/.dockerenv")) {
    return value;
  }
  return value.includes("redis://redis:") ? value.replace("redis://redis:", "redis://localhost:") : value;
}

async function safeClose(queue) {
  await Promise.race([
    queue.close(),
    new Promise((resolve) => setTimeout(resolve, 1500))
  ]);
}

function resolveModule(name) {
  try {
    return require.resolve(name);
  } catch {
    return require.resolve(`../apps/fiscal-worker/node_modules/${name}`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
