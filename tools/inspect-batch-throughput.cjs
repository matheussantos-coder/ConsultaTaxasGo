const { mkdirSync, writeFileSync } = require("node:fs");
const path = require("node:path");
const { PrismaClient } = require("@prisma/client");

const BATCH_ID = process.argv[2] || "2026-06-27-b08ac909";
const DATE_KEY = process.argv[3] || "2026-06-27";

async function main() {
  const prisma = new PrismaClient();

  try {
    const consultations = await prisma.consultation.findMany({
      where: {
        OR: [
          { metadata: { path: ["batchId"], equals: BATCH_ID } },
          { metadata: { path: ["dailyBatch", "batchId"], equals: BATCH_ID } }
        ]
      },
      select: {
        id: true,
        status: true,
        startedAt: true,
        completedAt: true,
        failedAt: true,
        queuedAt: true,
        updatedAt: true,
        errorMessage: true,
        provider: {
          select: {
            code: true
          }
        }
      }
    });

    const grouped = groupByProvider(consultations);
    const providers = Object.entries(grouped).map(([providerCode, items]) => summarizeProvider(providerCode, items));
    const outDir = path.resolve(process.cwd(), "storage", "reports", "daily", DATE_KEY, BATCH_ID);
    mkdirSync(outDir, { recursive: true });
    const outPath = path.join(outDir, "batch-throughput-analysis.json");
    writeFileSync(outPath, `${JSON.stringify({
      generatedAt: new Date().toISOString(),
      batchId: BATCH_ID,
      dateKey: DATE_KEY,
      providers,
      env: {
        GOIANIA_BATCH_CONCURRENCY: process.env.GOIANIA_BATCH_CONCURRENCY ?? null,
        DAILY_BATCH_SEQUENTIAL: process.env.DAILY_BATCH_SEQUENTIAL ?? null,
        GOIANIA_PROVIDER_WINDOW_WAIT_TIMEOUT_MS: process.env.GOIANIA_PROVIDER_WINDOW_WAIT_TIMEOUT_MS ?? null,
        GOIANIA_PROVIDER_WINDOW_ACQUIRE_TIMEOUT_MS: process.env.GOIANIA_PROVIDER_WINDOW_ACQUIRE_TIMEOUT_MS ?? null
      }
    }, null, 2)}\n`, "utf8");

    console.log(JSON.stringify({
      outPath,
      batchId: BATCH_ID,
      providers
    }, null, 2));
  } finally {
    await prisma.$disconnect();
  }
}

function groupByProvider(consultations) {
  return consultations.reduce((acc, item) => {
    const providerCode = item.provider.code;
    acc[providerCode] = acc[providerCode] ?? [];
    acc[providerCode].push(item);
    return acc;
  }, {});
}

function summarizeProvider(providerCode, items) {
  const started = items.filter((item) => item.startedAt);
  const queuedOnly = items.filter((item) => !item.startedAt && item.status === "QUEUED");
  const processing = items.filter((item) => item.status === "PROCESSING");
  const retrying = items.filter((item) => item.status === "RETRYING");
  const timedOut = items.filter((item) => item.status === "TIMEOUT");
  const failed = items.filter((item) => item.status === "FAILED");
  const stale = items.filter((item) => String(item.errorMessage ?? "").includes("STALE_NON_TERMINAL"));
  const durations = started
    .map((item) => {
      const finishedAt = item.failedAt ?? item.completedAt ?? null;
      if (!item.startedAt || !finishedAt) {
        return null;
      }
      return finishedAt.getTime() - item.startedAt.getTime();
    })
    .filter((value) => Number.isFinite(value));

  return {
    providerCode,
    total: items.length,
    queuedOnly: queuedOnly.length,
    started: started.length,
    processing: processing.length,
    retrying: retrying.length,
    timedOut: timedOut.length,
    failed: failed.length,
    stale: stale.length,
    avgDurationMs: durations.length ? Math.round(durations.reduce((sum, value) => sum + value, 0) / durations.length) : null,
    minDurationMs: durations.length ? Math.min(...durations) : null,
    maxDurationMs: durations.length ? Math.max(...durations) : null,
    effectiveConcurrencyObserved: maxOverlap(started),
    oldestQueuedAt: queuedOnly.length ? queuedOnly.map((item) => item.queuedAt.getTime()).sort((a, b) => a - b)[0] : null
  };
}

function maxOverlap(items) {
  const points = [];
  const now = Date.now();

  for (const item of items) {
    const start = item.startedAt?.getTime();
    const end = (item.failedAt ?? item.completedAt ?? item.updatedAt)?.getTime?.() ?? now;
    if (!start || !end) {
      continue;
    }
    points.push({ at: start, delta: 1 });
    points.push({ at: Math.max(end, start + 1), delta: -1 });
  }

  points.sort((a, b) => a.at - b.at || b.delta - a.delta);
  let current = 0;
  let max = 0;
  for (const point of points) {
    current += point.delta;
    if (current > max) {
      max = current;
    }
  }
  return max;
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
