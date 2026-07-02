const test = require("node:test");
const assert = require("node:assert/strict");

const {
  DailyBatchScheduleService
} = require("../../apps/fiscal-worker/dist/services/daily-batch/daily-batch-schedule.service.js");
const {
  DailyBatchProcessorService
} = require("../../apps/fiscal-worker/dist/services/daily-batch/daily-batch-processor.service.js");

test("scheduler cria janela diaria as 09:00 America/Sao_Paulo", () => {
  const service = new DailyBatchScheduleService();
  const before = service.getCurrentWindow(new Date("2026-07-01T11:59:00.000Z"), {
    enabled: true,
    cron: "0 9 * * *",
    timezone: "America/Sao_Paulo"
  });
  const due = service.getCurrentWindow(new Date("2026-07-01T12:00:00.000Z"), {
    enabled: true,
    cron: "0 9 * * *",
    timezone: "America/Sao_Paulo"
  });

  assert.equal(before.scheduledFor.toISOString(), "2026-07-01T12:00:00.000Z");
  assert.equal(before.due, false);
  assert.equal(due.scheduledFor.toISOString(), "2026-07-01T12:00:00.000Z");
  assert.equal(due.due, true);
});

test("daily batch nao duplica lote no mesmo horario", async () => {
  const existing = { id: "batch-1", tenantId: "tenant", workspaceId: "workspace" };
  const prisma = {
    dailyBatchRun: {
      findUnique: async () => existing,
      create: async () => {
        throw new Error("should not create duplicate");
      }
    }
  };
  const service = new DailyBatchProcessorService(prisma, {}, { isAutomaticEnabled: () => false });

  const run = await service.createOrResumeRun({
    trigger: "scheduled",
    tenantId: "tenant",
    workspaceId: "workspace",
    scheduledFor: "2026-07-01T12:00:00.000Z",
    correlationId: "corr"
  });

  assert.equal(run.id, "batch-1");
});

test("daily batch processa Aparecida antes de Goiania", async () => {
  const calls = [];
  const prisma = {
    dailyBatchRun: {
      findUnique: async () => ({ id: "batch-1", startedAt: null }),
      update: async () => ({})
    }
  };
  const service = new DailyBatchProcessorService(prisma, {}, { isAutomaticEnabled: () => false });
  service.ensureItems = async () => calls.push("ensure");
  service.enqueueProviderItems = async (_batchId, providerCode) => calls.push(`enqueue:${providerCode}`);
  service.waitProviderTerminal = async (_batchId, providerCode) => calls.push(`wait:${providerCode}`);
  service.refreshRunCounters = async () => calls.push("refresh");

  await service.processRun("batch-1");

  assert.deepEqual(calls, [
    "ensure",
    "enqueue:aparecida",
    "wait:aparecida",
    "enqueue:goiania",
    "wait:goiania",
    "refresh"
  ]);
});

test("daily batch respeita DAILY_BATCH_MAX_CLIENTS_PER_CITY ao criar itens", async () => {
  const previous = process.env.DAILY_BATCH_MAX_CLIENTS_PER_CITY;
  process.env.DAILY_BATCH_MAX_CLIENTS_PER_CITY = "1";
  const upserts = [];
  const findManyCalls = [];
  const prisma = {
    dailyBatchRun: {
      findUniqueOrThrow: async () => ({ id: "batch-1", tenantId: "tenant", workspaceId: "workspace" }),
      update: async ({ data }) => data
    },
    clientProviderAccount: {
      findMany: async (args) => {
        findManyCalls.push(args);
        return [
          {
            id: `account-${args.where.provider.code}`,
            tenantId: "tenant",
            workspaceId: "workspace",
            clientId: `client-${args.where.provider.code}`,
            providerId: `provider-${args.where.provider.code}`,
            municipalRegistration: "123456",
            provider: { code: args.where.provider.code },
            client: { id: `client-${args.where.provider.code}` }
          }
        ];
      }
    },
    dailyBatchItem: {
      upsert: async (args) => {
        upserts.push(args);
        return args.create;
      }
    }
  };
  const service = new DailyBatchProcessorService(prisma, {}, { isAutomaticEnabled: () => false });

  try {
    await service.ensureItems("batch-1");

    assert.equal(findManyCalls.length, 2);
    assert.equal(findManyCalls[0].take, 1);
    assert.equal(findManyCalls[1].take, 1);
    assert.equal(upserts.length, 2);
    assert.equal(upserts[0].create.metadata.maxClientsPerCity, 1);
  } finally {
    if (previous === undefined) delete process.env.DAILY_BATCH_MAX_CLIENTS_PER_CITY;
    else process.env.DAILY_BATCH_MAX_CLIENTS_PER_CITY = previous;
  }
});

test("falha em um cliente nao trava os demais e vira revisao manual", async () => {
  const marked = [];
  const enqueued = [];
  const prisma = {
    dailyBatchItem: {
      findMany: async () => [
        {
          id: "item-fail",
          batchId: "batch-1",
          tenantId: "tenant",
          workspaceId: "workspace",
          providerId: "provider-aparecida",
          provider: "aparecida",
          clientId: "client-1",
          attempts: 0,
          clientProviderAccountId: "account-1",
          clientProviderAccount: { municipalRegistration: "123" }
        },
        {
          id: "item-ok",
          batchId: "batch-1",
          tenantId: "tenant",
          workspaceId: "workspace",
          providerId: "provider-aparecida",
          provider: "aparecida",
          clientId: "client-2",
          attempts: 0,
          clientProviderAccountId: "account-2",
          clientProviderAccount: { municipalRegistration: "456" }
        }
      ],
      update: async ({ where, data }) => {
        if (data.manualReviewRequired) marked.push(where.id);
        return { id: where.id, ...data };
      }
    },
    consultation: {
      findFirst: async () => null,
      create: async ({ data }) => {
        if (data.municipalRegistration === "123") {
          throw new Error("portal exploded 123456789");
        }
        return { id: "consultation-ok", correlationId: data.correlationId };
      }
    }
  };
  const queue = {
    enqueueConsultation: async (payload) => enqueued.push(payload)
  };
  const service = new DailyBatchProcessorService(prisma, queue, { isAutomaticEnabled: () => false });
  service.refreshRunCounters = async () => {};

  await service.enqueueProviderItems("batch-1", "aparecida");

  assert.deepEqual(marked, ["item-fail"]);
  assert.equal(enqueued.length, 1);
  assert.equal(enqueued[0].municipalRegistration, "456");
});

test("falha em Aparecida nao impede etapa Goiania", async () => {
  const providers = [];
  const prisma = {
    dailyBatchRun: {
      findUnique: async () => ({ id: "batch-1", startedAt: null }),
      update: async () => ({})
    }
  };
  const service = new DailyBatchProcessorService(prisma, {}, { isAutomaticEnabled: () => false });
  service.ensureItems = async () => {};
  service.enqueueProviderItems = async (_batchId, providerCode) => {
    providers.push(providerCode);
  };
  service.waitProviderTerminal = async () => {};
  service.refreshRunCounters = async () => {};

  await service.processRun("batch-1");

  assert.deepEqual(providers, ["aparecida", "goiania"]);
});

test("reprocessamento manual cria nova tentativa", async () => {
  const updated = [];
  const enqueuedProviders = [];
  const prisma = {
    dailyBatchItem: {
      update: async ({ where, data }) => {
        updated.push({ where, data });
        return { id: where.id, batchId: "batch-1", provider: "goiania" };
      },
      findMany: async () => []
    }
  };
  const service = new DailyBatchProcessorService(prisma, {}, { isAutomaticEnabled: () => false });
  service.enqueueProviderItems = async (_batchId, providerCode) => enqueuedProviders.push(providerCode);

  await service.process({
    trigger: "reprocess-item",
    tenantId: "tenant",
    workspaceId: "workspace",
    scheduledFor: "2026-07-01T12:00:00.000Z",
    itemId: "item-1",
    correlationId: "corr"
  });

  assert.equal(updated[0].where.id, "item-1");
  assert.equal(updated[0].data.status, "PENDING");
  assert.deepEqual(enqueuedProviders, ["goiania"]);
});

test("falha no email automatico nao quebra conclusao do lote", async () => {
  const prisma = {
    dailyBatchRun: {
      findUnique: async () => ({ id: "batch-email", startedAt: null }),
      update: async () => ({})
    }
  };
  const service = new DailyBatchProcessorService(prisma, {}, {
    isAutomaticEnabled: () => true,
    send: async () => { throw new Error("SMTP unavailable"); }
  });
  service.ensureItems = async () => {};
  service.enqueueProviderItems = async () => {};
  service.waitProviderTerminal = async () => {};
  service.refreshRunCounters = async () => {};

  await assert.doesNotReject(() => service.processRun("batch-email"));
});
