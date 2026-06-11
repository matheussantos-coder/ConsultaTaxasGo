const test = require("node:test");
const assert = require("node:assert/strict");

const {
  createConsultation,
  dockerExecNode,
  uniqueRegistration,
  waitForConsultation
} = require("../helpers/fase02-test-utils.cjs");

test("consultation persistence stores request and response payloads with checksums", async () => {
  const municipalRegistration = uniqueRegistration("demo");
  const { token, consultation } = await createConsultation({
    municipalRegistration,
    metadata: {
      scenario: "integration-persistence"
    },
    correlationId: `corr-${municipalRegistration}`
  });

  const completed = await waitForConsultation(
    consultation.id,
    token,
    (item) => item.status === "SUCCESS"
  );

  const persistence = JSON.parse(
    dockerExecNode(`
      const { PrismaClient } = require('@prisma/client');
      const prisma = new PrismaClient();
      prisma.rawPayload.findMany({
        where: { consultationId: '${consultation.id}' },
        orderBy: { createdAt: 'asc' },
        select: { payloadType: true, checksum: true }
      }).then((rows) => console.log(JSON.stringify(rows))).finally(() => prisma.$disconnect());
    `)
  );

  assert.equal(completed.debts.length, 1);
  assert.equal(persistence.length, 2);
  assert.deepEqual(
    persistence.map((item) => item.payloadType),
    ["REQUEST", "RESPONSE"]
  );

  for (const payload of persistence) {
    assert.equal(payload.checksum.length, 64);
  }
});

test("active duplicate consultation is rejected before parallel execution", async () => {
  const municipalRegistration = uniqueRegistration("demo-duplicate");
  const { token } = await createConsultation({
    municipalRegistration,
    metadata: {
      scenario: "integration-duplicate"
    },
    correlationId: `corr-${municipalRegistration}`
  });

  await assert.rejects(
    createConsultation({
      municipalRegistration,
      metadata: {
        scenario: "integration-duplicate-second"
      },
      correlationId: `corr-${municipalRegistration}-second`
    }),
    (error) => {
      assert.equal(error.status, 409);
      return true;
    }
  );

  await waitForConsultation(
    JSON.parse(
      dockerExecNode(`
        const { PrismaClient } = require('@prisma/client');
        const prisma = new PrismaClient();
        prisma.consultation.findFirst({
          where: { municipalRegistration: '${municipalRegistration}' },
          orderBy: { createdAt: 'desc' },
          select: { id: true }
        }).then((row) => console.log(JSON.stringify(row))).finally(() => prisma.$disconnect());
      `)
    ).id,
    token,
    (item) => ["SUCCESS", "PARTIAL_SUCCESS", "FAILED", "BLOCKED", "TIMEOUT"].includes(item.status)
  );
});
