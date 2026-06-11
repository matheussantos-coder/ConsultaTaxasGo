const test = require("node:test");
const assert = require("node:assert/strict");

const {
  createConsultation,
  createDemoToken,
  dockerExecNode,
  getMetrics,
  getPayloads,
  uniqueRegistration,
  waitForConsultation
} = require("../helpers/fase02-test-utils.cjs");

test("payload inspector masks sensitive fields and metrics endpoint is exposed", async () => {
  const municipalRegistration = uniqueRegistration("demo");
  const { token, consultation } = await createConsultation({
    municipalRegistration,
    metadata: {
      authorization: "Bearer secret-token-123456",
      nested: {
        sessionId: "session-abcdef-123456"
      }
    },
    correlationId: `corr-${municipalRegistration}`
  });

  await waitForConsultation(consultation.id, token, (item) => item.status === "SUCCESS");

  const payloads = await getPayloads(consultation.id, token);
  const requestPayload = payloads.find((payload) => payload.payloadType === "REQUEST");

  assert.ok(requestPayload);
  assert.equal(requestPayload.payloadJson.metadata.authorization.includes("***"), true);
  assert.equal(requestPayload.payloadJson.metadata.nested.sessionId.includes("***"), true);

  const metrics = await getMetrics();
  assert.ok(metrics.includes("consultations_total"));
  assert.ok(metrics.includes("active_workers"));
  assert.ok(metrics.includes("dlq_total"));
});

test("stale consultation recovery re-enqueues orphaned processing rows safely", async () => {
  const token = await createDemoToken();
  const municipalRegistration = uniqueRegistration("demo-stale");
  const consultationId = JSON.parse(
    dockerExecNode(`
      const { PrismaClient, ConsultationStatus } = require('@prisma/client');
      const prisma = new PrismaClient();
      prisma.consultation.create({
        data: {
          tenantId: '11111111-1111-1111-1111-111111111111',
          workspaceId: '22222222-2222-2222-2222-222222222222',
          providerId: '33333333-3333-3333-3333-333333333333',
          correlationId: 'corr-${municipalRegistration}',
          municipalRegistration: '${municipalRegistration}',
          status: ConsultationStatus.PROCESSING,
          retryCount: 0,
          maxRetries: 2,
          lockedAt: new Date(Date.now() - 60000),
          lockToken: 'stale-lock-token',
          lockExpiresAt: new Date(Date.now() - 60000),
          assignedWorkerId: 'missing-worker',
          lastHeartbeatAt: new Date(Date.now() - 60000),
          timeoutAt: new Date(Date.now() - 60000)
        },
        select: { id: true }
      }).then((row) => console.log(JSON.stringify(row))).finally(() => prisma.$disconnect());
    `)
  ).id;

  const completed = await waitForConsultation(
    consultationId,
    token,
    (item) => item.status === "SUCCESS" && item.events.some((event) => event.type === "STALE_RECOVERED"),
    30000
  );

  assert.equal(completed.status, "SUCCESS");
  assert.ok(completed.events.some((event) => event.type === "STALE_RECOVERED"));
});
