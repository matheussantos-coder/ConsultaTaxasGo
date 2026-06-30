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

const {
  classifyOperationalOutcome,
  deriveReviewReason
} = require("../../apps/fiscal-gateway-api/src/modules/operation/operation-batch-outcome.ts");
const { OperationService } = require("../../apps/fiscal-gateway-api/src/modules/operation/operation.service.ts");

function buildConsultation(overrides = {}) {
  return {
    id: overrides.id ?? "consultation-1",
    tenantId: "tenant-1",
    workspaceId: "workspace-1",
    taxpayerId: null,
    providerId: overrides.providerId ?? "provider-1",
    correlationId: "corr-1",
    municipalRegistration: overrides.municipalRegistration ?? "123456",
    status: overrides.status ?? "SUCCESS",
    retryCount: overrides.retryCount ?? 0,
    maxRetries: 3,
    metadata: overrides.metadata ?? { batchId: "batch-1", cityCode: "GOIANIA" },
    queuedAt: new Date("2026-06-29T10:00:00.000Z"),
    startedAt: overrides.startedAt ?? new Date("2026-06-29T10:01:00.000Z"),
    requestedAt: new Date("2026-06-29T10:00:00.000Z"),
    completedAt: overrides.completedAt ?? new Date("2026-06-29T10:02:00.000Z"),
    failedAt: overrides.failedAt ?? null,
    lockedAt: null,
    lockToken: null,
    lockExpiresAt: null,
    assignedWorkerId: null,
    lastHeartbeatAt: null,
    timeoutAt: null,
    dlqMovedAt: null,
    dlqReason: overrides.dlqReason ?? null,
    errorMessage: overrides.errorMessage ?? null,
    createdAt: new Date("2026-06-29T10:00:00.000Z"),
    updatedAt: new Date("2026-06-29T10:02:00.000Z"),
    provider: {
      id: overrides.providerId ?? "provider-1",
      code: overrides.providerCode ?? "goiania",
      name: "Provider",
      status: "ACTIVE",
      configuration: null,
      createdAt: new Date("2026-06-29T00:00:00.000Z"),
      updatedAt: new Date("2026-06-29T00:00:00.000Z")
    },
    normalizedDebts: overrides.normalizedDebts ?? [],
    evidences: overrides.evidences ?? [],
    emailDispatches: overrides.emailDispatches ?? [],
    executionEvents: overrides.executionEvents ?? []
  };
}

function buildPrisma(consultations) {
  return {
    consultation: {
      findMany: async () => consultations
    },
    clientProviderAccount: {
      findMany: async () => [
        {
          id: "account-1",
          tenantId: "tenant-1",
          workspaceId: "workspace-1",
          clientId: "client-1",
          providerId: "provider-1",
          municipalRegistration: "123456",
          taxpayerId: null,
          externalAccountRef: null,
          status: "ACTIVE",
          metadata: null,
          createdAt: new Date("2026-06-29T00:00:00.000Z"),
          updatedAt: new Date("2026-06-29T00:00:00.000Z"),
          provider: { id: "provider-1", code: "goiania", name: "Goiania", status: "ACTIVE" },
          client: { id: "client-1", name: "Cliente A" }
        },
        {
          id: "account-2",
          tenantId: "tenant-1",
          workspaceId: "workspace-1",
          clientId: "client-2",
          providerId: "provider-2",
          municipalRegistration: "654321",
          taxpayerId: null,
          externalAccountRef: null,
          status: "ACTIVE",
          metadata: null,
          createdAt: new Date("2026-06-29T00:00:00.000Z"),
          updatedAt: new Date("2026-06-29T00:00:00.000Z"),
          provider: { id: "provider-2", code: "aparecida", name: "Aparecida", status: "ACTIVE" },
          client: { id: "client-2", name: "Cliente B" }
        }
      ]
    }
  };
}

test("classifyOperationalOutcome separa sucesso, retry later e provider unavailable", () => {
  assert.equal(
    classifyOperationalOutcome({
      status: "SUCCESS",
      hasDebts: true,
      hasPdf: true,
      sent: false,
      simulatedDispatch: true
    }),
    "SUCCESS"
  );

  assert.equal(
    classifyOperationalOutcome({
      status: "FAILED",
      hasDebts: false,
      hasPdf: false,
      sent: false,
      simulatedDispatch: false,
      errorCode: "GOIANIA_PROVIDER_WINDOW_BUSY"
    }),
    "RETRY_LATER"
  );

  assert.equal(
    classifyOperationalOutcome({
      status: "FAILED",
      hasDebts: false,
      hasPdf: false,
      sent: false,
      simulatedDispatch: false,
      errorCode: "APARECIDA_BOOTSTRAP_HTTP_503"
    }),
    "PROVIDER_UNAVAILABLE"
  );

  assert.match(
    deriveReviewReason(
      {
        status: "TIMEOUT",
        hasDebts: false,
        hasPdf: false,
        sent: false,
        simulatedDispatch: false,
        errorMessage: "Execution timed out after 60000ms"
      },
      "MANUAL_REVIEW"
    ),
    /timed out/i
  );
});

test("OperationService lista clientes por batchId com totais e filtro por outcome", async () => {
  const consultations = [
    buildConsultation({
      id: "success-1",
      providerId: "provider-1",
      providerCode: "goiania",
      municipalRegistration: "123456",
      normalizedDebts: [{ id: "debt-1" }],
      evidences: [{ id: "evidence-1", evidenceType: "PDF_CAPTURED" }],
      emailDispatches: [{ status: "DRY_RUN", metadata: { simulatedDispatch: true }, attachments: [] }],
      executionEvents: []
    }),
    buildConsultation({
      id: "review-1",
      providerId: "provider-2",
      providerCode: "aparecida",
      municipalRegistration: "654321",
      status: "TIMEOUT",
      completedAt: null,
      failedAt: new Date("2026-06-29T10:03:00.000Z"),
      errorMessage: "Execution timed out after 60000ms",
      executionEvents: [{ level: "ERROR", message: "Execution timed out after 60000ms", metadata: { errorCode: "TIMEOUT" } }],
      emailDispatches: [],
      evidences: []
    }),
    buildConsultation({
      id: "provider-1",
      providerId: "provider-1",
      providerCode: "goiania",
      municipalRegistration: "999999",
      status: "FAILED",
      completedAt: null,
      failedAt: new Date("2026-06-29T10:04:00.000Z"),
      executionEvents: [{ level: "ERROR", message: "Portal indisponivel", metadata: { errorCode: "APARECIDA_BOOTSTRAP_HTTP_503" } }],
      emailDispatches: [],
      evidences: []
    })
  ];

  const service = new OperationService(buildPrisma(consultations), { create: async () => ({ id: "consultation-1" }) });
  const result = await service.listBatchClients(
    "batch-1",
    { outcome: "MANUAL_REVIEW", page: "1", pageSize: "10" },
    { tenantId: "tenant-1", workspaceId: "workspace-1" }
  );

  assert.equal(result.batchId, "batch-1");
  assert.equal(result.totals.total, 1);
  assert.equal(result.totals.manualReview, 1);
  assert.equal(result.items[0].consultationId, "review-1");
  assert.equal(result.items[0].operationalOutcome, "MANUAL_REVIEW");
});

test("OperationService exporta CSV com colunas operacionais", async () => {
  const consultations = [
    buildConsultation({
      id: "success-1",
      providerId: "provider-1",
      providerCode: "goiania",
      municipalRegistration: "123456",
      normalizedDebts: [{ id: "debt-1" }],
      evidences: [{ id: "evidence-1", evidenceType: "PDF_CAPTURED" }],
      emailDispatches: [{ status: "DRY_RUN", metadata: { simulatedDispatch: true }, attachments: [] }],
      executionEvents: []
    })
  ];
  const service = new OperationService(buildPrisma(consultations), { create: async () => ({ id: "consultation-1" }) });

  const csv = await service.exportBatchClientsCsv(
    "batch-1",
    {},
    { tenantId: "tenant-1", workspaceId: "workspace-1" }
  );

  assert.match(csv, /"consultationId","clientId","clientName","providerCode"/i);
  assert.match(csv, /success-1/);
  assert.match(csv, /SUCCESS/);
});
