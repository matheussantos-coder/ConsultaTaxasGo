const { Queue } = require("../apps/fiscal-worker/node_modules/bullmq");
const IORedis = require("../apps/fiscal-worker/node_modules/ioredis");
const { existsSync } = require("node:fs");

async function main() {
  const connection = new IORedis(resolveRedisUrl(), {
    maxRetriesPerRequest: null
  });
  const queue = new Queue(process.env.DAILY_BATCH_QUEUE_NAME ?? "daily-tax-batch", {
    connection
  });
  const dryRun = process.argv.includes("--dry-run")
    ? true
    : process.argv.includes("--real")
      ? false
      : String(process.env.DAILY_BATCH_DRY_RUN ?? "false").toLowerCase() === "true";

  const job = await queue.add(
    "daily-municipal-validation-manual",
    {
      trigger: "manual",
      dryRun,
      force: process.argv.includes("--force")
    },
    {
      jobId: `daily-municipal-validation-manual-${Date.now()}`
    }
  );

  console.log(JSON.stringify({ queue: queue.name, jobId: job.id, dryRun }, null, 2));
  await safeClose(queue);
  connection.disconnect();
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
