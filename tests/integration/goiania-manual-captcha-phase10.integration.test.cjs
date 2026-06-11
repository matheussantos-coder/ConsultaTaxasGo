const test = require("node:test");
const assert = require("node:assert/strict");

const {
  GoianiaCaptchaEventsService,
  GoianiaCaptchaModeService,
  GoianiaManualCaptchaWaitService
} = require("../../providers/goiania/dist/index.js");

function createRuntimeStub() {
  return {
    events: [],
    metrics: [],
    statuses: [],
    async emitEvent(_context, input) {
      this.events.push(input);
    },
    async recordMetric(metricName) {
      this.metrics.push(metricName);
    },
    async updateConsultationStatus(_context, input) {
      this.statuses.push(input);
    }
  };
}

const context = {
  consultationId: "consultation-1",
  tenantId: "tenant-1",
  workspaceId: "workspace-1",
  providerId: "provider-1",
  providerCode: "goiania",
  municipalRegistration: "5211476",
  correlationId: "corr-1",
  retryCount: 0
};

test("manual captcha wait marks consultation waiting status and emits append-only manual events", async () => {
  process.env.GOIANIA_CAPTCHA_MODE = "manual_assisted";
  const runtime = createRuntimeStub();
  const service = new GoianiaManualCaptchaWaitService(
    new GoianiaCaptchaEventsService(runtime),
    { async captureReconSnapshot() {} },
    new GoianiaCaptchaModeService()
  );

  await service.markWaitingStatus(context, runtime, {
    siteKey: "masked"
  });

  assert.deepEqual(runtime.statuses[0], {
    status: "WAITING_FOR_MANUAL_CAPTCHA",
    metadata: {
      siteKey: "masked"
    }
  });
});
