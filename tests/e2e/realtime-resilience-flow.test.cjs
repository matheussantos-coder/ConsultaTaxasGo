const test = require("node:test");
const assert = require("node:assert/strict");

const {
  collectSseEvents,
  createConsultation,
  uniqueRegistration,
  waitForConsultation
} = require("../helpers/fase02-test-utils.cjs");

test("success consultation emits realtime completion events through SSE", async () => {
  const municipalRegistration = uniqueRegistration("slow");
  const { token, consultation } = await createConsultation({
    municipalRegistration,
    metadata: {
      scenario: "realtime-success"
    },
    correlationId: `corr-${municipalRegistration}`
  });

  const events = await collectSseEvents(consultation.id, token, {
    predicate: (items) => items.some((item) => item.type === "CONSULTATION_COMPLETED"),
    timeoutMs: 10000
  });

  const completed = await waitForConsultation(
    consultation.id,
    token,
    (item) => item.status === "SUCCESS"
  );

  assert.equal(completed.status, "SUCCESS");
  assert.ok(events.some((event) => event.type === "CONSULTATION_COMPLETED"));
});

test("retry consultation emits retrying events in realtime and completes successfully", async () => {
  const municipalRegistration = uniqueRegistration("retry");
  const { token, consultation } = await createConsultation({
    municipalRegistration,
    metadata: {
      scenario: "realtime-retry"
    },
    correlationId: `corr-${municipalRegistration}`
  });

  const events = await collectSseEvents(consultation.id, token, {
    predicate: (items) =>
      items.some((item) => item.type === "RETRY_SCHEDULED") &&
      items.some((item) => item.type === "CONSULTATION_COMPLETED"),
    timeoutMs: 12000
  });

  const completed = await waitForConsultation(
    consultation.id,
    token,
    (item) => item.status === "SUCCESS" && item.retryCount === 1,
    20000
  );

  assert.equal(completed.retryCount, 1);
  assert.ok(events.some((event) => event.type === "RETRY_SCHEDULED"));
  assert.ok(events.some((event) => event.type === "CONSULTATION_COMPLETED"));
});

test("hang consultation hits timeout orchestration and moves to DLQ", {
  skip: process.env.RUN_TIMING_E2E !== "true"
}, async () => {
  const municipalRegistration = uniqueRegistration("hang");
  const { token, consultation } = await createConsultation({
    municipalRegistration,
    metadata: {
      scenario: "timeout-dlq"
    },
    correlationId: `corr-${municipalRegistration}`
  });

  const completed = await waitForConsultation(
    consultation.id,
    token,
    (item) =>
      item.status === "TIMEOUT" &&
      item.events.some((event) => event.type === "CONSULTATION_TIMEOUT") &&
      item.events.some((event) => event.type === "DLQ_MOVED"),
    35000
  );

  assert.equal(completed.status, "TIMEOUT");
  assert.ok(completed.events.some((event) => event.type === "DLQ_MOVED"));
});

test("blocking consultation goes to DLQ without infinite retries", async () => {
  const municipalRegistration = uniqueRegistration("block");
  const { token, consultation } = await createConsultation({
    municipalRegistration,
    metadata: {
      scenario: "blocking-dlq"
    },
    correlationId: `corr-${municipalRegistration}`
  });

  const completed = await waitForConsultation(
    consultation.id,
    token,
    (item) => item.status === "BLOCKED" && item.events.some((event) => event.type === "DLQ_MOVED"),
    12000
  );

  assert.equal(completed.status, "BLOCKED");
  assert.equal(completed.retryCount >= 1, true);
});
