const test = require("node:test");
const assert = require("node:assert/strict");

const {
  createConsultation,
  getEvidences,
  getMetrics,
  waitForConsultation
} = require("../helpers/fase02-test-utils.cjs");

test("real Goiânia provider detects captcha, blocks execution and persists evidences", {
  skip: process.env.RUN_LIVE_INTEGRATION !== "true"
}, async () => {
  const municipalRegistration = "10404401360133";
  const { token, consultation } = await createConsultation({
    municipalRegistration,
    metadata: {
      scenario: "goiania-real-captcha"
    },
    correlationId: `corr-goiania-real-${Date.now()}`
  });

  const completed = await waitForConsultation(
    consultation.id,
    token,
    (item) =>
      item.status === "BLOCKED" &&
      item.events.some((event) => event.type === "CAPTCHA_DETECTED"),
    40000
  );

  const evidences = await getEvidences(consultation.id, token);
  const metrics = await getMetrics();

  assert.equal(completed.status, "BLOCKED");
  assert.ok(completed.events.some((event) => event.type === "CAPTCHA_DETECTED"));
  assert.ok(evidences.some((evidence) => evidence.evidenceType === "SCREENSHOT_CAPTCHA"));
  assert.ok(evidences.some((evidence) => evidence.evidenceType === "HTML_CAPTCHA"));
  assert.ok(metrics.includes("captcha_detected_total"));
  assert.ok(metrics.includes("screenshot_capture_total"));
});
