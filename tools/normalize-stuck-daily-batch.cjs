const { mkdirSync, writeFileSync, existsSync, readFileSync } = require("node:fs");
const path = require("node:path");
const { PrismaClient } = require(resolveModule("@prisma/client"));
const { Queue } = require(resolveModule("bullmq"));
const IORedis = require(resolveModule("ioredis"));

const TERMINAL_STATUSES = new Set(["SUCCESS", "FAILED", "TIMEOUT", "BLOCKED", "PARTIAL_SUCCESS"]);
const NON_TERMINAL_STATUSES = ["QUEUED", "PROCESSING", "RETRYING", "WAITING_FOR_MANUAL_CAPTCHA"];
const JOB_STATES = ["waiting", "active", "delayed", "paused", "prioritized"];
const NORMALIZATION_REASON = "MANUAL_BATCH_NORMALIZATION_AFTER_SUMMARY_CLOSED";

loadProjectEnv();

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.batchId || (args.apply && args.dryRun) || (!args.apply && !args.dryRun)) {
    console.error("usage: node tools/normalize-stuck-daily-batch.cjs --batch-id <batchId> --dry-run|--apply");
    process.exit(1);
  }

  const prisma = new PrismaClient();
  const connection = new IORedis(resolveRedisUrl(), {
    maxRetriesPerRequest: null
  });
  const queue = new Queue(process.env.CONSULTATION_QUEUE_NAME ?? "consultations", {
    connection
  });

  try {
    const report = await normalizeBatch({
      batchId: args.batchId,
      mode: args.apply ? "apply" : "dry-run",
      prisma,
      queue,
      env: process.env,
      projectRoot: process.cwd()
    });

    console.log(JSON.stringify(report, null, 2));
    if (report.aborted) {
      process.exitCode = 1;
    }
  } finally {
    await safeClose(queue);
    connection.disconnect();
    await prisma.$disconnect();
  }
}

async function normalizeBatch(input) {
  const { batchId, mode, prisma, queue, env, projectRoot } = input;
  const dateKey = inferDateKey(batchId);
  const consultations = await prisma.consultation.findMany({
    where: batchWhere(batchId),
    select: {
      id: true,
      status: true,
      startedAt: true,
      completedAt: true,
      failedAt: true,
      errorMessage: true,
      metadata: true,
      assignedWorkerId: true,
      lockExpiresAt: true,
      lastHeartbeatAt: true,
      timeoutAt: true,
      updatedAt: true,
      provider: {
        select: {
          code: true
        }
      }
    }
  });

  const consultationIds = consultations.map((item) => item.id);
  const jobs = consultationIds.length
    ? (await queue.getJobs(JOB_STATES, 0, 5000, true))
        .filter((job) => consultationIds.includes(asString(job?.data?.consultationId)))
    : [];

  const jobsDetailed = await Promise.all(jobs.map(async (job) => ({
    id: String(job.id ?? ""),
    state: await safeJobState(job),
    consultationId: asString(job?.data?.consultationId),
    timestamp: job.timestamp ?? null,
    delay: job.delay ?? 0
  })));

  const nonTerminalConsultations = consultations.filter((item) => !TERMINAL_STATUSES.has(String(item.status)));
  const nonTerminalIds = new Set(nonTerminalConsultations.map((item) => item.id));
  const relatedJobs = jobsDetailed.filter((item) => nonTerminalIds.has(item.consultationId));
  const statusCounts = countBy(consultations, (item) => String(item.status));
  const nonTerminalByStatus = countBy(nonTerminalConsultations, (item) => String(item.status));
  const jobsByState = countBy(relatedJobs, (item) => item.state);
  const liveActiveJobs = relatedJobs.filter((job) => {
    if (job.state !== "active") {
      return false;
    }
    const consultation = nonTerminalConsultations.find((item) => item.id === job.consultationId);
    return consultation ? hasFreshOwnership(consultation) : false;
  });

  const report = {
    generatedAt: new Date().toISOString(),
    batchId,
    dateKey,
    mode,
    env: {
      EMAIL_TEST_MODE: env.EMAIL_TEST_MODE ?? null,
      EMAIL_ALLOW_REAL_RECIPIENTS: env.EMAIL_ALLOW_REAL_RECIPIENTS ?? null,
      DAILY_BATCH_DRY_RUN: env.DAILY_BATCH_DRY_RUN ?? null
    },
    consultationsTotal: consultations.length,
    statusCounts,
    nonTerminalCount: nonTerminalConsultations.length,
    nonTerminalByStatus,
    relatedJobsCount: relatedJobs.length,
    jobsByState,
    liveActiveJobs,
    wouldNormalize: nonTerminalConsultations.map((item) => ({
      consultationId: item.id,
      fromStatus: item.status,
      providerCode: item.provider?.code ?? null,
      startedAt: item.startedAt?.toISOString?.() ?? null,
      errorMessage: item.errorMessage ?? null
    })),
    wouldRemoveJobs: relatedJobs,
    normalizedConsultations: [],
    removedJobs: [],
    aborted: false,
    reason: null,
    artifactPath: buildArtifactPath(projectRoot, dateKey, batchId)
  };

  if (mode === "dry-run") {
    writeArtifact(report.artifactPath, report);
    return report;
  }

  if (!isSafeEnv(env)) {
    report.aborted = true;
    report.reason = "ENVIRONMENT_UNSAFE_FOR_NORMALIZATION";
    writeArtifact(report.artifactPath, report);
    return report;
  }

  if (liveActiveJobs.length > 0) {
    report.aborted = true;
    report.reason = "ACTIVE_JOBS_WITH_FRESH_LOCK_OR_HEARTBEAT";
    writeArtifact(report.artifactPath, report);
    return report;
  }

  const removedJobs = [];
  for (const job of relatedJobs) {
    const removal = await removeJobSafe(queue, job.id);
    removedJobs.push({
      ...job,
      removed: removal.removed,
      error: removal.error
    });
  }

  const failedActiveRemoval = removedJobs.some((item) => item.state === "active" && item.removed !== true);
  if (failedActiveRemoval) {
    report.aborted = true;
    report.reason = "ACTIVE_JOB_REMOVAL_FAILED";
    report.removedJobs = removedJobs;
    writeArtifact(report.artifactPath, report);
    return report;
  }

  const normalizedConsultations = [];
  for (const consultation of nonTerminalConsultations) {
    const metadata = asRecord(consultation.metadata);
    const nextMetadata = {
      ...metadata,
      batchNormalization: {
        reason: NORMALIZATION_REASON,
        normalizedAt: new Date().toISOString(),
        previousStatus: consultation.status
      }
    };
    await prisma.consultation.update({
      where: {
        id: consultation.id
      },
      data: {
        status: "TIMEOUT",
        failedAt: new Date(),
        errorMessage: consultation.errorMessage || NORMALIZATION_REASON,
        lockedAt: null,
        lockToken: null,
        lockExpiresAt: null,
        assignedWorkerId: null,
        lastHeartbeatAt: null,
        timeoutAt: null,
        metadata: nextMetadata
      }
    });
    normalizedConsultations.push({
      consultationId: consultation.id,
      fromStatus: consultation.status,
      toStatus: "TIMEOUT"
    });
  }

  report.normalizedConsultations = normalizedConsultations;
  report.removedJobs = removedJobs;
  writeArtifact(report.artifactPath, report);
  return report;
}

function parseArgs(argv) {
  const args = {
    batchId: null,
    dryRun: false,
    apply: false
  };
  for (let index = 0; index < argv.length; index += 1) {
    const current = argv[index];
    if (current === "--batch-id") {
      args.batchId = argv[index + 1] ?? null;
      index += 1;
      continue;
    }
    if (current === "--dry-run") {
      args.dryRun = true;
      continue;
    }
    if (current === "--apply") {
      args.apply = true;
    }
  }
  return args;
}

function batchWhere(batchId) {
  return {
    OR: [
      { metadata: { path: ["batchId"], equals: batchId } },
      { metadata: { path: ["dailyBatch", "batchId"], equals: batchId } }
    ]
  };
}

function inferDateKey(batchId) {
  return /^\d{4}-\d{2}-\d{2}/.test(batchId) ? batchId.slice(0, 10) : new Date().toISOString().slice(0, 10);
}

function countBy(items, keySelector) {
  return items.reduce((acc, item) => {
    const key = String(keySelector(item));
    acc[key] = (acc[key] ?? 0) + 1;
    return acc;
  }, {});
}

function asString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : "";
}

function asRecord(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function hasFreshOwnership(consultation) {
  const now = Date.now();
  if (consultation.lockExpiresAt && consultation.lockExpiresAt.getTime() > now) {
    return true;
  }
  if (consultation.lastHeartbeatAt && now - consultation.lastHeartbeatAt.getTime() <= 120000) {
    return true;
  }
  return false;
}

function isSafeEnv(env) {
  return String(env.EMAIL_TEST_MODE ?? "").toLowerCase() === "true"
    && String(env.EMAIL_ALLOW_REAL_RECIPIENTS ?? "").toLowerCase() === "false";
}

async function removeJobSafe(queue, jobId) {
  try {
    const code = await queue.remove(jobId);
    return {
      removed: code === 1
    };
  } catch (error) {
    return {
      removed: false,
      error: error instanceof Error ? error.message : String(error)
    };
  }
}

async function safeJobState(job) {
  try {
    return await job.getState();
  } catch {
    return "unknown";
  }
}

function buildArtifactPath(projectRoot, dateKey, batchId) {
  return path.resolve(projectRoot, "storage", "reports", "daily", dateKey, batchId, "batch-normalization-report.json");
}

function writeArtifact(targetPath, payload) {
  mkdirSync(path.dirname(targetPath), { recursive: true });
  writeFileSync(targetPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
}

function resolveRedisUrl() {
  const value = process.env.REDIS_URL ?? "redis://localhost:6379";
  if (existsSync("/.dockerenv")) {
    return value;
  }
  return value.includes("redis://redis:") ? value.replace("redis://redis:", "redis://localhost:") : value;
}

function resolveModule(name) {
  try {
    return require.resolve(name);
  } catch {
    const candidates = [
      path.resolve(process.cwd(), "node_modules", name),
      path.resolve(process.cwd(), "apps", "fiscal-worker", "node_modules", name)
    ];
    for (const candidate of candidates) {
      try {
        return require.resolve(candidate);
      } catch {
        continue;
      }
    }
    throw new Error(`Cannot resolve module ${name}`);
  }
}

function loadProjectEnv() {
  const envCandidates = [
    path.resolve(process.cwd(), ".env"),
    path.resolve(process.cwd(), ".env.local")
  ];

  for (const envPath of envCandidates) {
    if (existsSync(envPath)) {
      const lines = readFileSync(envPath, "utf8").split(/\r?\n/);
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) {
          continue;
        }
        const separatorIndex = trimmed.indexOf("=");
        if (separatorIndex <= 0) {
          continue;
        }
        const key = trimmed.slice(0, separatorIndex).trim();
        if (!key || Object.prototype.hasOwnProperty.call(process.env, key)) {
          continue;
        }
        const rawValue = trimmed.slice(separatorIndex + 1).trim();
        process.env[key] = rawValue.replace(/^['"]|['"]$/g, "");
      }
    }
  }
}

async function safeClose(queue) {
  await Promise.race([
    queue.close(),
    new Promise((resolve) => setTimeout(resolve, 1500))
  ]);
}

module.exports = {
  normalizeBatch,
  parseArgs,
  batchWhere,
  inferDateKey,
  isSafeEnv
};

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
