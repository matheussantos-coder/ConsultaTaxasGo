const fs = require("node:fs");
const path = require("node:path");
const { PrismaClient } = require("@prisma/client");
const { DailyBatchService } = require("../apps/fiscal-worker/dist/services/daily-batch/daily-batch.service.js");

loadEnvFile(path.resolve(process.cwd(), ".env"));

const dateKey = process.argv[2] ?? new Date().toISOString().slice(0, 10);

async function main() {
  const prisma = new PrismaClient();
  const service = new DailyBatchService(
    prisma,
    { enqueueConsultation: async () => ({}) },
    { acquire: async () => true, release: async () => true },
    {},
    { counts: async () => ({ waiting: 0, failed: 0, completed: 0 }) },
    { counts: async () => ({ waiting: 0, failed: 0, completed: 0 }) },
    {
      inspectRedisVersion: async () => "n/a",
      sendSummary: async () => ({ sent: false, providerMessageId: null }),
      sendAlert: async () => ({})
    },
    { post: async () => ({}) },
    { check: async () => ({ healthy: true }) }
  );

  try {
    const cities = [
      { cityCode: "APARECIDA_DE_GOIANIA", providerCode: "aparecida" },
      { cityCode: "GOIANIA", providerCode: "goiania" }
    ];

    const cityResults = [];
    for (const city of cities) {
      const result = await service.selectEligibleAccounts(city.providerCode, dateKey);
      const blockedReasons = countReasons(result.blockedClients.map((item) => item.reason));
      cityResults.push({
        cityCode: city.cityCode,
        loaded: result.loadedCount,
        eligible: result.accounts.length,
        blocked: result.blockedClients.length,
        blockedReasons
      });
    }

    const loadedTotal = cityResults.reduce((sum, item) => sum + item.loaded, 0);
    const eligibleTotal = cityResults.reduce((sum, item) => sum + item.eligible, 0);
    const blockedTotal = cityResults.reduce((sum, item) => sum + item.blocked, 0);

    const rawLimit = process.env.DAILY_BATCH_MAX_CLIENTS_PER_CITY ?? null;
    const numericLimit = Number(rawLimit);
    const effectiveLimit = rawLimit == null || rawLimit === "" || !Number.isFinite(numericLimit) || numericLimit <= 0
      ? "unlimited"
      : numericLimit;

    console.log(JSON.stringify({
      dateKey,
      env: {
        EMAIL_TEST_MODE: process.env.EMAIL_TEST_MODE ?? null,
        EMAIL_ALLOW_REAL_RECIPIENTS: process.env.EMAIL_ALLOW_REAL_RECIPIENTS ?? null,
        OPERATION_SUMMARY_EMAIL: process.env.OPERATION_SUMMARY_EMAIL ?? null,
        DAILY_BATCH_MAX_CLIENTS_PER_CITY: rawLimit,
        DAILY_BATCH_MAX_CLIENTS_PER_CITY_EFFECTIVE: effectiveLimit,
        DAILY_BATCH_DRY_RUN: process.env.DAILY_BATCH_DRY_RUN ?? null
      },
      totals: {
        loaded: loadedTotal,
        eligible: eligibleTotal,
        blocked: blockedTotal
      },
      cities: cityResults
    }, null, 2));
  } finally {
    await prisma.$disconnect();
  }
}

function countReasons(reasons) {
  return reasons.reduce((acc, reason) => {
    acc[reason] = (acc[reason] ?? 0) + 1;
    return acc;
  }, {});
}

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) {
    return;
  }

  const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/u);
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
    const value = rawValue.replace(/^"(.*)"$/u, "$1").replace(/^'(.*)'$/u, "$1");
    process.env[key] = value;
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
