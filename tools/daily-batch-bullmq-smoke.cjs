const { Queue } = require("../apps/fiscal-worker/node_modules/bullmq");
const IORedis = require("../apps/fiscal-worker/node_modules/ioredis");
const { existsSync, mkdirSync, readFileSync, writeFileSync } = require("node:fs");
const path = require("node:path");

async function main() {
  const connection = new IORedis(resolveRedisUrl(), {
    maxRetriesPerRequest: null
  });
  const queue = new Queue(process.env.DAILY_BATCH_QUEUE_NAME ?? "daily-tax-batch", {
    connection
  });
  const now = new Date();
  const dateDir = now.toISOString().slice(0, 10);
  const timeDir = now.toISOString().slice(11, 19).replace(/:/g, "");
  const artifactDir = path.resolve(process.cwd(), "storage", "smokes", "daily-batch-bullmq", dateDir, timeDir);
  mkdirSync(artifactDir, { recursive: true });

  const info = await connection.info("server");
  const redisVersion = info.split("\n").find((entry) => entry.startsWith("redis_version:"))?.split(":")[1]?.trim() ?? "unknown";
  const major = Number(redisVersion.split(".")[0] ?? "0");
  const repeatableJobs = typeof queue.getJobSchedulers === "function"
    ? await queue.getJobSchedulers()
    : await queue.getRepeatableJobs();

  const waitingBefore = await queue.getWaitingCount();
  const job = await queue.add(
    "daily-municipal-validation-manual",
    {
      trigger: "manual",
      dryRun: true
    },
    {
      jobId: `smoke-daily-municipal-validation-manual-${Date.now()}`
    }
  );

  const waitingAfter = await queue.getWaitingCount();
  const schedulerPath = path.resolve(process.cwd(), "storage", "reports", "daily", "scheduler-status.json");
  const schedulerStatus = existsSync(schedulerPath) ? JSON.parse(readFileSync(schedulerPath, "utf8")) : null;
  let manualJobResult = { id: job.id, state: "unknown", result: null };
  for (let attempt = 0; attempt < 45; attempt += 1) {
    const liveJob = await queue.getJob(String(job.id));
    if (!liveJob) {
      break;
    }
    const state = await liveJob.getState();
    if (["completed", "failed"].includes(state)) {
      manualJobResult = {
        id: liveJob.id,
        state,
        result: state === "completed" ? await liveJob.returnvalue : await liveJob.failedReason
      };
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  const summary = {
    queue: queue.name,
    redisVersion,
    redisCompatible: major >= 6,
    schedulerStarted: Boolean(schedulerStatus),
    repeatableRegistered: repeatableJobs.length > 0,
    cron: process.env.DAILY_BATCH_CRON ?? "0 9 * * *",
    timezone: process.env.DAILY_BATCH_TIMEZONE ?? "America/Sao_Paulo",
    waitingBefore,
    waitingAfter,
    schedulerSnapshotExists: existsSync(schedulerPath),
    manualJobResult,
    artifactDir
  };

  writeFileSync(path.join(artifactDir, "metadata.json"), JSON.stringify({
    generatedAt: now.toISOString(),
    queue: queue.name
  }, null, 2));
  writeFileSync(path.join(artifactDir, "scheduler-status.json"), JSON.stringify(schedulerStatus, null, 2));
  writeFileSync(path.join(artifactDir, "repeatable-jobs.json"), JSON.stringify(repeatableJobs, null, 2));
  writeFileSync(path.join(artifactDir, "manual-job-result.json"), JSON.stringify(manualJobResult, null, 2));
  writeFileSync(path.join(artifactDir, "smoke-summary.json"), JSON.stringify(summary, null, 2));

  console.log(JSON.stringify(summary, null, 2));

  await safeClose(queue);
  connection.disconnect();

  if (!summary.redisCompatible || !summary.repeatableRegistered) {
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

async function safeClose(queue) {
  await Promise.race([
    queue.close(),
    new Promise((resolve) => setTimeout(resolve, 1500))
  ]);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
