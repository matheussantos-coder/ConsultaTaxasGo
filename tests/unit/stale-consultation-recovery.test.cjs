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

const { StaleConsultationRecoveryService } = require("../../apps/fiscal-worker/src/services/recovery/stale-consultation-recovery.service.ts");

test("stale recovery reenfileira com suffix proprio para escapar de deduplicacao antiga", async () => {
  const enqueues = [];
  const service = new StaleConsultationRecoveryService(
    {
      consultation: {
        findMany: async () => ([
          {
            id: "consult-1",
            status: "PROCESSING",
            tenantId: "tenant-1",
            workspaceId: "workspace-1",
            providerId: "provider-1",
            correlationId: "corr-1",
            municipalRegistration: "6079121",
            retryCount: 1,
            lockedAt: new Date(Date.now() - 60_000),
            lockToken: "lock-1",
            lockExpiresAt: new Date(Date.now() - 60_000),
            assignedWorkerId: "missing-worker",
            lastHeartbeatAt: new Date(Date.now() - 60_000),
            timeoutAt: new Date(Date.now() - 60_000),
            provider: {
              code: "goiania"
            }
          }
        ]),
        update: async () => ({})
      },
      workerHeartbeat: {
        findUnique: async () => null
      }
    },
    {
      enqueueConsultation: async (payload, delayMs, options) => {
        enqueues.push({ payload, delayMs, options });
        return {};
      }
    },
    {
      create: async () => ({})
    },
    {
      getPolicy: () => ({
        staleAfterMs: 60_000
      })
    }
  );

  await service.recover();

  assert.equal(enqueues.length, 1);
  assert.equal(enqueues[0].payload.consultationId, "consult-1");
  assert.equal(enqueues[0].payload.attempt, 1);
  assert.match(enqueues[0].options.deduplicationSuffix, /^stale_recovery_/);
});
