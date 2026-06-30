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

const { ConsultationStatus } = require("@prisma/client");
const { ConsultationExecutionService } = require("../../apps/fiscal-worker/src/services/execution/consultation-execution.service.ts");
const { ProviderErrorClassifierService } = require("../../apps/fiscal-worker/src/services/policies/provider-error-classifier.service.ts");
const { ProviderPolicyService } = require("../../apps/fiscal-worker/src/services/policies/provider-policy.service.ts");

function createService(overrides = {}) {
  const executionEventsCalls = [];
  const enqueueCalls = [];
  const dlqCalls = [];
  const updateCalls = [];

  const prisma = overrides.prisma ?? {
    consultation: {
      update: async (input) => {
        updateCalls.push(input);
        return input;
      }
    }
  };

  const service = new ConsultationExecutionService(
    prisma,
    overrides.executionEvents ?? {
      create: async (input) => {
        executionEventsCalls.push(input);
        return input;
      }
    },
    overrides.providersRegistry ?? {},
    overrides.rawPayloadPersistence ?? {},
    overrides.debtNormalizationService ?? {},
    overrides.queueService ?? {
      enqueueConsultation: async (...args) => {
        enqueueCalls.push(args);
        return {};
      },
      moveToDlq: async (...args) => {
        dlqCalls.push(args);
        return {};
      }
    },
    overrides.providerPolicyService ?? new ProviderPolicyService(),
    overrides.providerErrorClassifier ?? new ProviderErrorClassifierService(),
    overrides.distributedLockService ?? {},
    overrides.timeoutManager ?? {},
    overrides.workerIdentity ?? { workerId: "worker-test-1" }
  );

  return {
    service,
    executionEventsCalls,
    enqueueCalls,
    dlqCalls,
    updateCalls
  };
}

test("GOIANIA_PROVIDER_WINDOW_BUSY gera requeue operacional sem DLQ e sem incrementar retryCount", async () => {
  const { service, executionEventsCalls, enqueueCalls, dlqCalls, updateCalls } = createService({
    providerErrorClassifier: {
      classify: () => ({
        category: "RETRYABLE",
        retryable: true,
        reason: "GOIANIA_PROVIDER_WINDOW_BUSY",
        fatal: false
      })
    }
  });
  const consultation = {
    id: "consultation-1",
    correlationId: "corr-1",
    tenantId: "tenant-1",
    workspaceId: "workspace-1",
    providerId: "provider-1",
    provider: { code: "goiania" },
    municipalRegistration: "123456",
    retryCount: 0,
    status: ConsultationStatus.PROCESSING,
    metadata: {
      dailyBatch: {
        batchId: "batch-1"
      }
    }
  };

  await service.handleFailure(
    consultation,
    new Error("GOIANIA_PROVIDER_WINDOW_BUSY"),
    new ProviderPolicyService().getPolicy("goiania"),
    Date.now() - 1500
  );

  assert.equal(dlqCalls.length, 0);
  assert.equal(enqueueCalls.length, 1);
  assert.equal(enqueueCalls[0][1], 30000);
  assert.equal(enqueueCalls[0][0].attempt, 0);
  assert.equal(updateCalls.length, 1);
  assert.equal(updateCalls[0].data.status, ConsultationStatus.QUEUED);
  assert.equal(updateCalls[0].data.retryCount, undefined);
  assert.equal(updateCalls[0].data.errorMessage, null);
  assert.equal(updateCalls[0].data.metadata.windowBusyRequeues, 1);
  assert.equal(updateCalls[0].data.metadata.providerWindowPending, true);
  assert.equal(
    executionEventsCalls.some((item) => item.message === "GOIANIA_PROVIDER_WINDOW_BUSY_REQUEUED"),
    true
  );
});
