const { existsSync } = require("node:fs");
const { Queue } = require(resolveModule("bullmq"));
const IORedis = require(resolveModule("ioredis"));

const QUEUES = [
  process.env.DAILY_BATCH_QUEUE_NAME ?? "daily-tax-batch",
  "consultations",
  "consultations-dlq",
  process.env.EMAIL_DISPATCH_QUEUE_NAME ?? "email-dispatch"
];

async function main() {
  const connection = new IORedis(resolveRedisUrl(), {
    maxRetriesPerRequest: null
  });

  const summary = [];

  try {
    for (const queueName of QUEUES) {
      const queue = new Queue(queueName, { connection });
      try {
        const counts = await queue.getJobCounts("waiting", "active", "completed", "failed", "delayed");
        summary.push({
          queue: queueName,
          waiting: counts.waiting ?? 0,
          active: counts.active ?? 0,
          completed: counts.completed ?? 0,
          failed: counts.failed ?? 0,
          delayed: counts.delayed ?? 0
        });
      } finally {
        await safeClose(queue);
      }
    }
  } finally {
    connection.disconnect();
  }

  console.log(JSON.stringify({
    generatedAt: new Date().toISOString(),
    queues: summary
  }, null, 2));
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
