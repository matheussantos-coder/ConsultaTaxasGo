const test = require("node:test");
const assert = require("node:assert/strict");
require("reflect-metadata/Reflect.js");
require("ts-node").register({
  transpileOnly: true,
  compilerOptions: {
    module: "commonjs",
    moduleResolution: "node"
  }
});

const { DailyBatchService } = require("../../apps/fiscal-worker/src/services/daily-batch/daily-batch.service.ts");
const { normalizeBatch } = require("../../tools/normalize-stuck-daily-batch.cjs");

function createService(overrides = {}) {
  const prisma = overrides.prisma ?? {
    consultation: { findMany: async () => [], create: async () => ({}) },
    rawPayload: { create: async () => ({}) },
    clientProviderAccount: { findMany: async () => [] },
    emailDispatch: { findFirst: async () => null, findMany: async () => [] }
  };
  const consultationQueue = overrides.consultationQueue ?? {
    enqueueConsultation: async () => ({}),
    removeJobsForConsultationIds: async () => []
  };
  const distributedLock = overrides.distributedLock ?? {
    acquire: async () => true,
    release: async () => true
  };
  const executionEvents = overrides.executionEvents ?? {};
  const dailyBatchQueue = overrides.dailyBatchQueue ?? {
    counts: async () => ({ waiting: 0, failed: 0, completed: 0 })
  };
  const emailDispatchQueue = overrides.emailDispatchQueue ?? {
    counts: async () => ({ waiting: 0, failed: 0, completed: 0 })
  };
  const notifications = overrides.notifications ?? {
    inspectRedisVersion: async () => "7.0.0",
    sendSummary: async () => ({ sent: false, providerMessageId: null }),
    sendAlert: async () => ({})
  };
  const internalApi = overrides.internalApi ?? {
    post: async () => ({ reason: "SIMULATED_EMAIL_DISPATCH", simulation: { attachmentCount: 1, attachmentPayloadValidated: true } })
  };
  return new DailyBatchService(
    prisma,
    consultationQueue,
    distributedLock,
    executionEvents,
    dailyBatchQueue,
    emailDispatchQueue,
    notifications,
    internalApi
  );
}

test("resolveCityOrder mantem Aparecida antes de Goiania por padrao", () => {
  const service = createService();
  const cityOrder = service.resolveCityOrder();
  assert.deepEqual(cityOrder, ["APARECIDA_DE_GOIANIA", "GOIANIA"]);
});

test("run retorna SKIPPED_ALREADY_RUNNING quando lock do dia nao e adquirido", async () => {
  const service = createService({
    distributedLock: {
      acquire: async () => false,
      release: async () => true
    }
  });
  service.writeSchedulerStatus = async () => {};

  const result = await service.run({
    trigger: "manual",
    requestedDate: "2026-06-18",
    dryRun: true
  });

  assert.equal(result.skipped, true);
  assert.equal(result.reason, "SKIPPED_ALREADY_RUNNING");
});

test("run retorna SKIPPED_ALREADY_COMPLETED quando ja existe marcador do dia", async () => {
  const service = createService();
  service.writeSchedulerStatus = async () => {};
  service.hasCompletedBatch = async () => true;

  const result = await service.run({
    trigger: "manual",
    requestedDate: "2026-06-18",
    dryRun: true
  });

  assert.equal(result.skipped, true);
  assert.equal(result.reason, "SKIPPED_ALREADY_COMPLETED");
});

test("run executa Aparecida antes de Goiania e gera resumo consolidado", async () => {
  const order = [];
  let writtenSummary = null;
  const service = createService();

  service.writeSchedulerStatus = async () => {};
  service.hasCompletedBatch = async () => false;
  service.writeCompletionMarker = async () => {};
  service.writeSummaryFiles = async (summary) => {
    writtenSummary = summary;
  };
  service.runCity = async ({ cityCode }) => {
    order.push(cityCode);
    return {
      cityCode,
      providerCode: cityCode === "APARECIDA_DE_GOIANIA" ? "aparecida" : "goiania",
      providerLabel: cityCode === "APARECIDA_DE_GOIANIA" ? "Aparecida de Goiania" : "Goiania",
      status: "COMPLETED",
      startedAt: "2026-06-18T10:00:00.000Z",
      finishedAt: "2026-06-18T10:10:00.000Z",
      fatal: false,
      stats: {
        loaded: 1,
        eligible: 1,
        consulted: 1,
        noDebts: 0,
        withDebts: 1,
        pdfValid: 1,
        sent: 1,
        simulatedDispatches: 0,
        blocked: 0,
        ignored: 0,
        errors: 0,
        dispatchesCreated: 1,
        providerSubmissions: 1,
        totalAmount: 150
      },
      consultationIds: [`consult-${cityCode}`],
      executionIds: [`consult-${cityCode}`],
      emailDispatchIds: [`dispatch-${cityCode}`],
      providerMessageIds: [`provider-${cityCode}`],
      failureTypes: {},
      blockedTypes: {},
      ignoredTypes: {},
      blockedClients: [],
      errors: [],
      logs: [{ event: "CITY_RUN_COMPLETED", at: "2026-06-18T10:10:00.000Z" }]
    };
  };

  const result = await service.run({
    trigger: "manual",
    requestedDate: "2026-06-18",
    dryRun: true
  });

  assert.deepEqual(order, ["APARECIDA_DE_GOIANIA", "GOIANIA"]);
  assert.equal(result.status, "COMPLETED");
  assert.equal(writtenSummary.dailyRunId, "2026-06-18");
  assert.equal(writtenSummary.cities.APARECIDA_DE_GOIANIA.status, "COMPLETED");
  assert.equal(writtenSummary.cities.GOIANIA.status, "COMPLETED");
  assert.equal(writtenSummary.totalProcessed, 2);
  assert.equal(writtenSummary.totalPdfsAttached, 2);
});

test("run sobrescreve payload inseguro para dry-run quando ambiente esta em modo seguro", async () => {
  const previous = {
    dailyBatchEnabled: process.env.DAILY_BATCH_ENABLED,
    dailyBatchDryRun: process.env.DAILY_BATCH_DRY_RUN,
    emailTestMode: process.env.EMAIL_TEST_MODE,
    allowRealRecipients: process.env.EMAIL_ALLOW_REAL_RECIPIENTS,
    skipLate: process.env.DAILY_BATCH_SKIP_LATE_SCHEDULED_RUN
  };
  process.env.DAILY_BATCH_ENABLED = "true";
  process.env.DAILY_BATCH_DRY_RUN = "true";
  process.env.EMAIL_TEST_MODE = "true";
  process.env.EMAIL_ALLOW_REAL_RECIPIENTS = "false";
  process.env.DAILY_BATCH_SKIP_LATE_SCHEDULED_RUN = "false";

  const receivedDryRuns = [];
  let writtenSummary = null;
  const service = createService();
  service.writeSchedulerStatus = async () => {};
  service.hasCompletedBatch = async () => false;
  service.writeCompletionMarker = async () => {};
  service.writeSummaryFiles = async (summary) => {
    writtenSummary = summary;
  };
  service.runCity = async ({ cityCode, dryRun }) => {
    receivedDryRuns.push({ cityCode, dryRun });
    return {
      cityCode,
      providerCode: cityCode === "APARECIDA_DE_GOIANIA" ? "aparecida" : "goiania",
      providerLabel: cityCode === "APARECIDA_DE_GOIANIA" ? "Aparecida de Goiania" : "Goiania",
      status: "COMPLETED",
      startedAt: "2026-06-18T10:00:00.000Z",
      finishedAt: "2026-06-18T10:00:01.000Z",
      fatal: false,
      stats: {
        loaded: 0,
        eligible: 0,
        consulted: 0,
        noDebts: 0,
        withDebts: 0,
        pdfValid: 0,
        sent: 0,
        simulatedDispatches: 0,
        blocked: 0,
        ignored: 0,
        errors: 0,
        dispatchesCreated: 0,
        providerSubmissions: 0,
        totalAmount: 0
      },
      consultationIds: [],
      executionIds: [],
      emailDispatchIds: [],
      providerMessageIds: [],
      failureTypes: {},
      blockedTypes: {},
      ignoredTypes: {},
      blockedClients: [],
      errors: [],
      logs: []
    };
  };

  try {
    await service.run({
      trigger: "scheduled",
      dryRun: false,
      requestedDate: "2026-06-18"
    });
  } finally {
    process.env.DAILY_BATCH_ENABLED = previous.dailyBatchEnabled;
    process.env.DAILY_BATCH_DRY_RUN = previous.dailyBatchDryRun;
    process.env.EMAIL_TEST_MODE = previous.emailTestMode;
    process.env.EMAIL_ALLOW_REAL_RECIPIENTS = previous.allowRealRecipients;
    process.env.DAILY_BATCH_SKIP_LATE_SCHEDULED_RUN = previous.skipLate;
  }

  assert.deepEqual(receivedDryRuns, [
    { cityCode: "APARECIDA_DE_GOIANIA", dryRun: true },
    { cityCode: "GOIANIA", dryRun: true }
  ]);
  assert.equal(writtenSummary.dryRun, true);
  assert.equal(writtenSummary.logs.some((entry) => entry.event === "SECURITY_PAYLOAD_OVERRIDDEN_BY_ENV"), true);
});

test("runCity interrompe Aparecida antes do enfileiramento apos 3 erros HTTP 503 consecutivos", async () => {
  const service = createService({
    prisma: {
      consultation: {
        findMany: async () => [],
        create: async () => {
          throw new Error("consultation.create nao deveria ser chamado");
        }
      },
      rawPayload: { create: async () => ({}) },
      clientProviderAccount: {
        findMany: async () => ([
          {
            id: "account-1",
            tenantId: "tenant-1",
            workspaceId: "workspace-1",
            providerId: "provider-ap",
            municipalRegistration: "123456",
            clientId: "client-1",
            provider: { code: "aparecida", status: "ACTIVE" },
            client: {
              id: "client-1",
              name: "Cliente Aparecida",
              status: "ACTIVE",
              processingBlocked: false,
              isTest: false,
              contacts: [{ email: "cliente@example.com", isActive: true, isBilling: true, isPrimary: true, metadata: {} }]
            }
          }
        ])
      },
      emailDispatch: { findFirst: async () => null, findMany: async () => [] }
    },
  });
  service.sleep = async () => {};
  service.assertAparecidaPreflight = async () => {
    throw new Error("APARECIDA_BOOTSTRAP_HTTP_503");
  };

  const result = await service.runCity({
    cityCode: "APARECIDA_DE_GOIANIA",
    dateKey: "2026-06-28",
    batchId: "2026-06-28-test",
    dailyRunId: "2026-06-28",
    trigger: "manual",
    dryRun: true
  });

  assert.equal(result.fatal, true);
  assert.equal(result.status, "APARECIDA_BOOTSTRAP_HTTP_503");
  assert.equal(result.stats.enqueued, 0);
  assert.equal(result.errors[0].providerUnavailable, true);
  assert.equal(result.errors[0].errorCode, "APARECIDA_BOOTSTRAP_HTTP_503");
  assert.equal(result.errors[0].errorMessage, "Portal de Aparecida indisponivel no momento da execucao");
  assert.equal(result.errors[0].affectedClients, 1);
});

test("runCity de Aparecida enfileira normalmente quando o preflight passa", async () => {
  let created = 0;
  let enqueued = 0;
  const service = createService({
    prisma: {
      consultation: {
        create: async () => {
          created += 1;
          return { id: "consult-1", correlationId: "corr-1" };
        },
        findMany: async () => ([
          {
            id: "consult-1",
            tenantId: "tenant-1",
            workspaceId: "workspace-1",
            providerId: "provider-ap",
            status: "SUCCESS",
            startedAt: new Date("2026-06-28T10:00:00.000Z"),
            completedAt: new Date("2026-06-28T10:00:05.000Z"),
            failedAt: null,
            errorMessage: null,
            metadata: {},
            normalizedDebts: [],
            emailDispatches: [],
            provider: { code: "aparecida" }
          }
        ])
      },
      rawPayload: { create: async () => ({}) },
      clientProviderAccount: {
        findMany: async () => ([
          {
            id: "account-1",
            tenantId: "tenant-1",
            workspaceId: "workspace-1",
            providerId: "provider-ap",
            municipalRegistration: "123456",
            clientId: "client-1",
            provider: { code: "aparecida", status: "ACTIVE" },
            client: {
              id: "client-1",
              name: "Cliente Aparecida",
              status: "ACTIVE",
              processingBlocked: false,
              isTest: false,
              contacts: [{ email: "cliente@example.com", isActive: true, isBilling: true, isPrimary: true, metadata: {} }]
            }
          }
        ])
      },
      emailDispatch: { findFirst: async () => null, findMany: async () => [] }
    },
    consultationQueue: {
      enqueueConsultation: async () => {
        enqueued += 1;
        return {};
      }
    },
  });
  service.waitForTerminal = async () => {};
  service.assertAparecidaPreflight = async () => {};

  const result = await service.runCity({
    cityCode: "APARECIDA_DE_GOIANIA",
    dateKey: "2026-06-28",
    batchId: "2026-06-28-test",
    dailyRunId: "2026-06-28",
    trigger: "manual",
    dryRun: true
  });

  assert.equal(created, 1);
  assert.equal(enqueued, 1);
  assert.equal(result.fatal, false);
  assert.equal(result.stats.enqueued, 1);
});

test("selectEligibleAccounts ignora consulta stale e deduplica cadastro normalizado", async () => {
  const accountBase = {
    tenantId: "tenant-1",
    workspaceId: "workspace-1",
    providerId: "provider-ap",
    status: "ACTIVE",
    provider: { code: "aparecida", status: "ACTIVE" },
    client: {
      id: "client-1",
      name: "Cliente Duplicado",
      status: "ACTIVE",
      processingBlocked: false,
      isTest: false,
      contacts: [
        {
          email: "cliente@example.com",
          isActive: true,
          isBilling: true,
          isPrimary: true,
          metadata: {}
        }
      ]
    }
  };

  const service = createService({
    prisma: {
      clientProviderAccount: {
        findMany: async () => ([
          {
            ...accountBase,
            id: "account-1",
            clientId: "client-1",
            municipalRegistration: "54.067.594/0001-87"
          },
          {
            ...accountBase,
            id: "account-2",
            clientId: "client-1",
            municipalRegistration: "54067594000187"
          }
        ])
      },
      consultation: {
        findMany: async () => ([
          {
            id: "consult-stale",
            providerId: "provider-ap",
            municipalRegistration: "54067594000187",
            status: "PROCESSING",
            assignedWorkerId: null,
            lockExpiresAt: new Date("2026-06-18T10:00:00.000Z"),
            lastHeartbeatAt: null,
            timeoutAt: new Date("2026-06-18T10:00:00.000Z"),
            updatedAt: new Date("2026-06-18T10:00:00.000Z")
          }
        ])
      },
      emailDispatch: {
        findMany: async () => []
      }
    }
  });

  const result = await service.selectEligibleAccounts("aparecida", "2026-06-18");

  assert.equal(result.accounts.length, 1);
  assert.equal(result.blockedClients.length, 1);
  assert.equal(result.blockedClients[0].reason, "DUPLICATED_PROVIDER_ACCOUNT_NORMALIZED_REGISTRATION");
});

test("selectEligibleAccounts bloqueia consulta realmente ativa mesmo com timeoutAt expirado se heartbeat estiver fresco", async () => {
  const account = {
    id: "account-1",
    tenantId: "tenant-1",
    workspaceId: "workspace-1",
    providerId: "provider-ap",
    clientId: "client-1",
    municipalRegistration: "54067594000187",
    status: "ACTIVE",
    provider: { code: "aparecida", status: "ACTIVE" },
    client: {
      id: "client-1",
      name: "Cliente Ativo",
      status: "ACTIVE",
      processingBlocked: false,
      isTest: false,
      contacts: [
        {
          email: "cliente@example.com",
          isActive: true,
          isBilling: true,
          isPrimary: true,
          metadata: {}
        }
      ]
    }
  };

  const service = createService({
    prisma: {
      clientProviderAccount: {
        findMany: async () => ([account])
      },
      consultation: {
        findMany: async () => ([
          {
            id: "consult-live",
            providerId: "provider-ap",
            municipalRegistration: "54.067.594/0001-87",
            status: "PROCESSING",
            assignedWorkerId: "worker-1",
            lockExpiresAt: new Date(Date.now() + 30_000),
            lastHeartbeatAt: new Date(),
            timeoutAt: new Date(Date.now() - 5_000),
            updatedAt: new Date()
          }
        ])
      },
      emailDispatch: {
        findMany: async () => []
      }
    }
  });

  const result = await service.selectEligibleAccounts("aparecida", "2026-06-18");

  assert.equal(result.accounts.length, 0);
  assert.equal(result.blockedClients.length, 1);
  assert.equal(result.blockedClients[0].reason, "CONSULTATION_ALREADY_RUNNING");
});

test("selectEligibleAccounts nao limita quando DAILY_BATCH_MAX_CLIENTS_PER_CITY esta ausente", async () => {
  const previous = process.env.DAILY_BATCH_MAX_CLIENTS_PER_CITY;
  delete process.env.DAILY_BATCH_MAX_CLIENTS_PER_CITY;

  try {
    const accounts = Array.from({ length: 5 }, (_, index) => ({
      id: `account-${index + 1}`,
      tenantId: "tenant-1",
      workspaceId: "workspace-1",
      providerId: "provider-ap",
      clientId: `client-${index + 1}`,
      municipalRegistration: `5406759400018${index}`,
      status: "ACTIVE",
      provider: { code: "aparecida", status: "ACTIVE" },
      client: {
        id: `client-${index + 1}`,
        name: `Cliente ${index + 1}`,
        status: "ACTIVE",
        processingBlocked: false,
        isTest: false,
        contacts: [{ email: `cliente${index + 1}@example.com`, isActive: true, isBilling: true, isPrimary: true, metadata: {} }]
      }
    }));

    const service = createService({
      prisma: {
        clientProviderAccount: {
          findMany: async (query) => {
            assert.equal("take" in query, false);
            return accounts;
          }
        },
        consultation: { findMany: async () => [] },
        emailDispatch: { findMany: async () => [] }
      }
    });

    const result = await service.selectEligibleAccounts("aparecida", "2026-06-18");
    assert.equal(result.loadedCount, 5);
    assert.equal(result.accounts.length, 5);
  } finally {
    process.env.DAILY_BATCH_MAX_CLIENTS_PER_CITY = previous;
  }
});

test("selectEligibleAccounts nao limita quando DAILY_BATCH_MAX_CLIENTS_PER_CITY=0", async () => {
  const previous = process.env.DAILY_BATCH_MAX_CLIENTS_PER_CITY;
  process.env.DAILY_BATCH_MAX_CLIENTS_PER_CITY = "0";

  try {
    const service = createService({
      prisma: {
        clientProviderAccount: {
          findMany: async (query) => {
            assert.equal("take" in query, false);
            return [];
          }
        },
        consultation: { findMany: async () => [] },
        emailDispatch: { findMany: async () => [] }
      }
    });

    await service.selectEligibleAccounts("aparecida", "2026-06-18");
  } finally {
    process.env.DAILY_BATCH_MAX_CLIENTS_PER_CITY = previous;
  }
});

test("selectEligibleAccounts aplica limite apenas quando DAILY_BATCH_MAX_CLIENTS_PER_CITY e explicito", async () => {
  const previous = process.env.DAILY_BATCH_MAX_CLIENTS_PER_CITY;
  process.env.DAILY_BATCH_MAX_CLIENTS_PER_CITY = "3";

  try {
    const service = createService({
      prisma: {
        clientProviderAccount: {
          findMany: async (query) => {
            assert.equal(query.take, 3);
            return [];
          }
        },
        consultation: { findMany: async () => [] },
        emailDispatch: { findMany: async () => [] }
      }
    });

    await service.selectEligibleAccounts("aparecida", "2026-06-18");
  } finally {
    process.env.DAILY_BATCH_MAX_CLIENTS_PER_CITY = previous;
  }
});

test("run ignora execucao agendada fora da janela aceita e classifica atraso", async () => {
  const previous = {
    dailyBatchEnabled: process.env.DAILY_BATCH_ENABLED,
    dailyBatchDryRun: process.env.DAILY_BATCH_DRY_RUN,
    skipLate: process.env.DAILY_BATCH_SKIP_LATE_SCHEDULED_RUN,
    tolerance: process.env.DAILY_BATCH_SCHEDULE_START_TOLERANCE_MINUTES
  };
  process.env.DAILY_BATCH_ENABLED = "true";
  process.env.DAILY_BATCH_DRY_RUN = "true";
  process.env.DAILY_BATCH_SKIP_LATE_SCHEDULED_RUN = "true";
  process.env.DAILY_BATCH_SCHEDULE_START_TOLERANCE_MINUTES = "2";

  const RealDate = Date;
  global.Date = class extends RealDate {
    constructor(...args) {
      if (args.length === 0) {
        super("2026-06-27T13:19:45.000Z");
        return;
      }
      super(...args);
    }
    static now() {
      return new RealDate("2026-06-27T13:19:45.000Z").getTime();
    }
  };

  try {
    const service = createService();
    service.writeSchedulerStatus = async () => {};
    const result = await service.run({
      trigger: "scheduled",
      dryRun: true,
      requestedDate: "2026-06-27"
    });

    assert.equal(result.skipped, true);
    assert.equal(result.reason, "SCHEDULE_MISSED_AND_PROCESSED_LATE");
  } finally {
    global.Date = RealDate;
    process.env.DAILY_BATCH_ENABLED = previous.dailyBatchEnabled;
    process.env.DAILY_BATCH_DRY_RUN = previous.dailyBatchDryRun;
    process.env.DAILY_BATCH_SKIP_LATE_SCHEDULED_RUN = previous.skipLate;
    process.env.DAILY_BATCH_SCHEDULE_START_TOLERANCE_MINUTES = previous.tolerance;
  }
});

test("runCity encerra Goiania com bloqueio operacional sem fatal provider error quando nao ha elegiveis consultaveis", async () => {
  const service = createService();
  service.selectEligibleAccounts = async () => ({
    loadedCount: 2,
    accounts: [],
    blockedClients: [
      { clientId: "client-1", clientName: "Cliente 1", reason: "CONSULTATION_ALREADY_RUNNING" },
      { clientId: "client-2", clientName: "Cliente 2", reason: "CONSULTATION_ALREADY_RUNNING" }
    ]
  });
  service.assertCityPreflight = async () => {
    throw new Error("nao deveria validar provider sem elegiveis");
  };

  const result = await service.runCity({
    cityCode: "GOIANIA",
    dateKey: "2026-06-27",
    batchId: "batch-1",
    dailyRunId: "2026-06-27",
    trigger: "scheduled",
    dryRun: true
  });

  assert.equal(result.fatal, false);
  assert.equal(result.status, "COMPLETED_WITH_FAILURES");
  assert.equal(result.stats.loaded, 2);
  assert.equal(result.stats.eligible, 0);
  assert.equal(result.stats.blocked, 2);
  assert.equal(result.stats.consulted, 0);
});

test("waitForTerminal terminaliza consulta stale de Goiania com timeout seguro", async () => {
  let findManyCalls = 0;
  const updatedIds = [];
  const service = createService({
    prisma: {
      consultation: {
        findMany: async () => {
          findManyCalls += 1;
          if (findManyCalls === 1) {
            return [
              {
                id: "consult-go-stale",
                status: "PROCESSING",
                assignedWorkerId: null,
                lockExpiresAt: new Date("2026-06-18T10:00:00.000Z"),
                lastHeartbeatAt: null,
                timeoutAt: new Date("2026-06-18T10:00:00.000Z"),
                errorMessage: "Execucao Goiania aguardando janela de concorrencia",
                updatedAt: new Date("2026-06-18T10:00:00.000Z")
              }
            ];
          }

          return [{ status: "TIMEOUT" }];
        },
        update: async ({ where, data }) => {
          updatedIds.push({ id: where.id, status: data.status });
          return { id: where.id, ...data };
        }
      }
    }
  });

  await service.waitForTerminal("GOIANIA", ["consult-go-stale"]);

  assert.deepEqual(updatedIds, [{ id: "consult-go-stale", status: "TIMEOUT" }]);
});

test("waitForTerminal nao terminaliza consulta com heartbeat fresco apenas porque timeoutAt expirou", async () => {
  let findManyCalls = 0;
  const updatedIds = [];
  const originalSetTimeout = global.setTimeout;
  global.setTimeout = (fn, _ms, ...args) => originalSetTimeout(fn, 0, ...args);

  try {
    const service = createService({
      prisma: {
        consultation: {
          findMany: async () => {
            findManyCalls += 1;
            if (findManyCalls === 1) {
              return [
                {
                  id: "consult-ap-live",
                  status: "PROCESSING",
                  assignedWorkerId: "worker-1",
                  lockExpiresAt: new Date(Date.now() + 30_000),
                  lastHeartbeatAt: new Date(),
                  timeoutAt: new Date(Date.now() - 1_000),
                  errorMessage: null,
                  updatedAt: new Date()
                }
              ];
            }

            return [
              {
                id: "consult-ap-live",
                status: "TIMEOUT",
                assignedWorkerId: null,
                lockExpiresAt: null,
                lastHeartbeatAt: null,
                timeoutAt: null,
                errorMessage: "Execution timed out after 240000ms",
                updatedAt: new Date()
              }
            ];
          },
          update: async ({ where, data }) => {
            updatedIds.push({ id: where.id, status: data.status });
            return { id: where.id, ...data };
          }
        }
      }
    });

    await service.waitForTerminal("APARECIDA_DE_GOIANIA", ["consult-ap-live"]);
  } finally {
    global.setTimeout = originalSetTimeout;
  }

  assert.deepEqual(updatedIds, []);
});

test("waitForTerminal nao marca como stale consulta queued ainda nao iniciada apenas por envelhecimento da fila", async () => {
  let findManyCalls = 0;
  const updatedIds = [];
  const originalSetTimeout = global.setTimeout;
  global.setTimeout = (fn, _ms, ...args) => originalSetTimeout(fn, 0, ...args);

  try {
    const service = createService({
      prisma: {
        consultation: {
          findMany: async () => {
            findManyCalls += 1;
            if (findManyCalls === 1) {
              return [
                {
                  id: "consult-queued",
                  status: "QUEUED",
                  startedAt: null,
                  assignedWorkerId: null,
                  lockExpiresAt: null,
                  lastHeartbeatAt: null,
                  timeoutAt: null,
                  errorMessage: null,
                  updatedAt: new Date(Date.now() - 5 * 60_000)
                }
              ];
            }

            return [
              {
                id: "consult-queued",
                status: "SUCCESS",
                startedAt: new Date(),
                assignedWorkerId: null,
                lockExpiresAt: null,
                lastHeartbeatAt: null,
                timeoutAt: null,
                errorMessage: null,
                updatedAt: new Date()
              }
            ];
          },
          update: async ({ where, data }) => {
            updatedIds.push({ id: where.id, status: data.status });
            return { id: where.id, ...data };
          }
        }
      }
    });

    await service.waitForTerminal("GOIANIA", ["consult-queued"]);
  } finally {
    global.setTimeout = originalSetTimeout;
  }

  assert.deepEqual(updatedIds, []);
});

test("runCity encerra Goiania com status especifico quando preflight de provider falha", async () => {
  const service = createService();
  service.selectEligibleAccounts = async () => ({
    loadedCount: 1,
    accounts: [{
      id: "account-1",
      tenantId: "tenant-1",
      workspaceId: "workspace-1",
      providerId: "provider-go",
      clientId: "client-1",
      municipalRegistration: "123456",
      provider: { code: "goiania", status: "ACTIVE" },
      client: {
        id: "client-1",
        name: "Cliente 1",
        status: "ACTIVE",
        processingBlocked: false,
        isTest: false,
        contacts: [{ email: "cliente@example.com", isActive: true, isBilling: true, isPrimary: true, metadata: {} }]
      }
    }],
    blockedClients: []
  });
  service.assertCityPreflight = async () => {
    throw new Error("GOIANIA_PROVIDER_DNS_FAILURE");
  };

  const result = await service.runCity({
    cityCode: "GOIANIA",
    dateKey: "2026-06-27",
    batchId: "batch-1",
    dailyRunId: "2026-06-27",
    trigger: "manual",
    dryRun: true
  });

  assert.equal(result.status, "GOIANIA_PROVIDER_DNS_FAILURE");
  assert.equal(result.fatal, true);
  assert.equal(result.stats.consulted, 0);
});

test("waitForTerminal terminaliza pendencias remanescentes quando estoura timeout global da cidade", async () => {
  const previousTimeout = process.env.DAILY_BATCH_CITY_TIMEOUT_MS_GOIANIA;
  process.env.DAILY_BATCH_CITY_TIMEOUT_MS_GOIANIA = "1";
  const updatedIds = [];
  const originalSetTimeout = global.setTimeout;
  global.setTimeout = (fn, _ms, ...args) => originalSetTimeout(fn, 0, ...args);

  try {
    const service = createService({
      prisma: {
        consultation: {
          findMany: async () => [
            {
              id: "consult-go-queued",
              status: "QUEUED",
              startedAt: null,
              assignedWorkerId: null,
              lockExpiresAt: null,
              lastHeartbeatAt: null,
              timeoutAt: null,
              errorMessage: null,
              updatedAt: new Date()
            }
          ],
          update: async ({ where, data }) => {
            updatedIds.push({ id: where.id, status: data.status, errorMessage: data.errorMessage });
            return { id: where.id, ...data };
          }
        }
      }
    });

    const result = await service.waitForTerminal("GOIANIA", ["consult-go-queued"]);
    assert.equal(result.timedOut, true);
    assert.equal(result.normalizedCount, 1);
  } finally {
    process.env.DAILY_BATCH_CITY_TIMEOUT_MS_GOIANIA = previousTimeout;
    global.setTimeout = originalSetTimeout;
  }

  assert.deepEqual(updatedIds, [{
    id: "consult-go-queued",
    status: "TIMEOUT",
    errorMessage: "TIMEOUT_OPERATIONAL_BATCH_CLOSED"
  }]);
});

test("run registra auditoria quando fecha batch com consultas nao terminais normalizadas", async () => {
  let writtenSummary = null;
  const service = createService({
    prisma: {
      consultation: {
        findMany: async (query) => {
          if (query.where?.status?.in) {
            return [{
              id: "consult-go-1",
              status: "QUEUED",
              errorMessage: null,
              metadata: {
                cityCode: "GOIANIA",
                dailyBatch: { batchId: "batch-1", cityCode: "GOIANIA" }
              }
            }];
          }

          if (query.where?.id?.in) {
            return [{
              id: "consult-go-1",
              status: "TIMEOUT",
              startedAt: null,
              errorMessage: "TIMEOUT_OPERATIONAL_BATCH_CLOSED",
              metadata: {
                cityCode: "GOIANIA",
                dailyBatch: { batchId: "batch-1", cityCode: "GOIANIA" }
              },
              normalizedDebts: [],
              emailDispatches: []
            }];
          }

          return [];
        },
        update: async ({ where, data }) => ({ id: where.id, ...data }),
        create: async () => ({})
      },
      rawPayload: { create: async () => ({}) },
      clientProviderAccount: { findMany: async () => [] },
      emailDispatch: { findFirst: async () => null, findMany: async () => [] }
    }
  });

  service.writeSchedulerStatus = async () => {};
  service.hasCompletedBatch = async () => false;
  service.writeCompletionMarker = async () => {};
  service.writeSummaryFiles = async (summary) => {
    writtenSummary = summary;
  };
  service.runCity = async ({ cityCode }) => ({
    cityCode,
    providerCode: cityCode === "GOIANIA" ? "goiania" : "aparecida",
    providerLabel: cityCode === "GOIANIA" ? "Goiania" : "Aparecida de Goiania",
    status: "COMPLETED_WITH_FAILURES",
    startedAt: "2026-06-28T21:00:00.000Z",
    finishedAt: "2026-06-28T21:10:00.000Z",
    fatal: cityCode === "GOIANIA",
    stats: {
      loaded: cityCode === "GOIANIA" ? 1 : 0,
      eligible: cityCode === "GOIANIA" ? 1 : 0,
      enqueued: cityCode === "GOIANIA" ? 1 : 0,
      started: 0,
      completed: 0,
      requeued: 0,
      pendingWindow: 0,
      windowBusyRequeues: 0,
      nonTerminalAtClose: 0,
      consulted: 0,
      noDebts: 0,
      withDebts: 0,
      pdfValid: 0,
      sent: 0,
      simulatedDispatches: 0,
      blocked: 0,
      ignored: 0,
      errors: 0,
      failed: 0,
      stale: 0,
      timedOut: 0,
      dispatchesCreated: 0,
      providerSubmissions: 0,
      totalAmount: 0
    },
    consultationIds: cityCode === "GOIANIA" ? ["consult-go-1"] : [],
    executionIds: cityCode === "GOIANIA" ? ["consult-go-1"] : [],
    emailDispatchIds: [],
    providerMessageIds: [],
    failureTypes: {},
    blockedTypes: {},
    ignoredTypes: {},
    blockedClients: [],
    providerHealth: {
      created: 0,
      started: 0,
      completed: 0,
      consulted: 0,
      failed: 0,
      stale: 0,
      timedOut: 0,
      successRate: 0,
      errorRate: 0,
      staleRate: 0,
      healthStatus: "UNAVAILABLE"
    },
    errors: [],
    logs: []
  });

  await service.run({
    trigger: "manual",
    requestedDate: "2026-06-28",
    dryRun: true,
    force: true,
    cityOrder: ["GOIANIA"]
  });

  assert.equal(writtenSummary.batchClosedWithNonTerminalConsultations, true);
  assert.equal(writtenSummary.nonTerminalCount, 1);
  assert.equal(writtenSummary.nonTerminalByStatus.QUEUED, 1);
  assert.equal(writtenSummary.cities.GOIANIA.stats.nonTerminalAtClose, 1);
  assert.equal(writtenSummary.cities.GOIANIA.stats.timedOut, 1);
});

test("normalize-stuck-daily-batch dry-run nao altera nada e apply afeta apenas o batch informado", async () => {
  const updates = [];
  const removals = [];
  const prisma = {
    consultation: {
      findMany: async ({ where }) => {
        if (!where?.OR) {
          return [];
        }
        return [{
          id: "consult-batch-1",
          status: "QUEUED",
          startedAt: null,
          completedAt: null,
          failedAt: null,
          errorMessage: null,
          metadata: {
            batchId: "batch-1",
            dailyBatch: { batchId: "batch-1", cityCode: "GOIANIA" }
          },
          assignedWorkerId: null,
          lockExpiresAt: null,
          lastHeartbeatAt: null,
          timeoutAt: null,
          updatedAt: new Date(),
          provider: { code: "goiania" }
        }];
      },
      update: async ({ where, data }) => {
        updates.push({ id: where.id, status: data.status, errorMessage: data.errorMessage });
        return { id: where.id, ...data };
      }
    }
  };
  const queue = {
    getJobs: async () => [{
      id: "job-1",
      data: { consultationId: "consult-batch-1" },
      getState: async () => "waiting",
      timestamp: Date.now(),
      delay: 0
    }],
    remove: async (jobId) => {
      removals.push(jobId);
      return 1;
    }
  };

  const dryRun = await normalizeBatch({
    batchId: "batch-1",
    mode: "dry-run",
    prisma,
    queue,
    env: {
      EMAIL_TEST_MODE: "true",
      EMAIL_ALLOW_REAL_RECIPIENTS: "false"
    },
    projectRoot: process.cwd()
  });
  assert.equal(dryRun.nonTerminalCount, 1);
  assert.equal(updates.length, 0);
  assert.equal(removals.length, 0);

  const apply = await normalizeBatch({
    batchId: "batch-1",
    mode: "apply",
    prisma,
    queue,
    env: {
      EMAIL_TEST_MODE: "true",
      EMAIL_ALLOW_REAL_RECIPIENTS: "false"
    },
    projectRoot: process.cwd()
  });
  assert.equal(apply.aborted, false);
  assert.equal(updates.length, 1);
  assert.equal(updates[0].status, "TIMEOUT");
  assert.deepEqual(removals, ["job-1"]);
});
