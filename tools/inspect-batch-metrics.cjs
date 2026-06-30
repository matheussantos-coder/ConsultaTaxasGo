const { PrismaClient } = require("@prisma/client");

const BATCH_ID = process.argv[2];

if (!BATCH_ID) {
  console.error("usage: node tools/inspect-batch-metrics.cjs <batchId>");
  process.exit(1);
}

async function main() {
  const prisma = new PrismaClient();

  try {
    const batchWhere = {
      OR: [
        { metadata: { path: ["batchId"], equals: BATCH_ID } },
        { metadata: { path: ["dailyBatch", "batchId"], equals: BATCH_ID } }
      ]
    };

    const consultations = await prisma.consultation.findMany({
      where: batchWhere,
      select: {
        id: true,
        status: true,
        startedAt: true,
        completedAt: true,
        failedAt: true,
        errorMessage: true,
        provider: {
          select: {
            code: true
          }
        },
        normalizedDebts: {
          select: {
            id: true
          }
        }
      }
    });

    const dispatches = await prisma.emailDispatch.findMany({
      where: {
        consultation: batchWhere
      },
      select: {
        id: true,
        status: true,
        providerMessageId: true,
        toEmails: true,
        createdAt: true
      }
    });

    const byProvider = {};
    for (const consultation of consultations) {
      const providerCode = consultation.provider.code;
      const provider = byProvider[providerCode] ?? {
        providerCode,
        total: 0,
        started: 0,
        statuses: {},
        withDebts: 0,
        withoutDebts: 0,
        failedMessages: {}
      };

      provider.total += 1;
      provider.statuses[consultation.status] = (provider.statuses[consultation.status] ?? 0) + 1;
      if (consultation.startedAt) provider.started += 1;
      if (consultation.status === "SUCCESS" || consultation.status === "PARTIAL_SUCCESS") {
        if (consultation.normalizedDebts.length > 0) {
          provider.withDebts += 1;
        } else {
          provider.withoutDebts += 1;
        }
      }
      if (consultation.errorMessage) {
        provider.failedMessages[consultation.errorMessage] = (provider.failedMessages[consultation.errorMessage] ?? 0) + 1;
      }
      byProvider[providerCode] = provider;
    }

    console.log(JSON.stringify({
      batchId: BATCH_ID,
      env: {
        EMAIL_TEST_MODE: process.env.EMAIL_TEST_MODE ?? null,
        EMAIL_ALLOW_REAL_RECIPIENTS: process.env.EMAIL_ALLOW_REAL_RECIPIENTS ?? null,
        DAILY_BATCH_MAX_CLIENTS_PER_CITY: process.env.DAILY_BATCH_MAX_CLIENTS_PER_CITY ?? null,
        DAILY_BATCH_DRY_RUN: process.env.DAILY_BATCH_DRY_RUN ?? null,
        OPERATION_SUMMARY_EMAIL: process.env.OPERATION_SUMMARY_EMAIL ?? null
      },
      consultationsTotal: consultations.length,
      dispatchCount: dispatches.length,
      providerMessageIds: dispatches.filter((item) => item.providerMessageId).length,
      byProvider: Object.values(byProvider),
      dispatches
    }, null, 2));
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
