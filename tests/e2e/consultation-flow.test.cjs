const test = require("node:test");
const assert = require("node:assert/strict");

const {
  createConsultation,
  uniqueRegistration,
  waitForConsultation
} = require("../helpers/fase02-test-utils.cjs");
const {
  GoianiaCaptchaEventsService,
  CaptchaOrchestratorService,
  CaptchaProviderMetricsService,
  CaptchaProviderRegistryService,
  CaptchaProviderSelectorService,
  NopechaCaptchaProviderService,
  TwoCaptchaProviderService
} = require("../../providers/goiania/dist/index.js");

test("consultation flow executes retry lifecycle end-to-end", async () => {
  const municipalRegistration = uniqueRegistration("retry");
  const { token, consultation } = await createConsultation({
    municipalRegistration,
    metadata: {
      scenario: "e2e-retry"
    },
    correlationId: `corr-${municipalRegistration}`
  });

  const completed = await waitForConsultation(
    consultation.id,
    token,
    (item) => item.status === "SUCCESS" && item.retryCount >= 1,
    25000
  );

  assert.equal(completed.status, "SUCCESS");
  assert.equal(completed.retryCount, 1);
  assert.equal(completed.debts.length, 1);
  assert.ok(
    completed.events.some((event) => event.type === "RETRY_SCHEDULED"),
    "Expected retry event to be appended"
  );
  assert.ok(
    completed.events.some((event) => event.type === "CONSULTATION_COMPLETED"),
    "Expected completion event to be appended"
  );
});

test("automatic captcha flow can fail over between providers without manual interaction", async () => {
  process.env.CAPTCHA_PROVIDER_PRIMARY = "2captcha";
  process.env.CAPTCHA_PROVIDER_FALLBACK = "nopecha";
  process.env.CAPTCHA_PROVIDER_MAX_RETRIES = "1";
  process.env.TWOCAPTCHA_MAX_RETRIES = "1";
  process.env.CAPTCHA_PROVIDER_FAILOVER_ENABLED = "true";

  const runtime = {
    events: [],
    attempts: [],
    async emitEvent(_context, input) {
      this.events.push(input);
    },
    async recordMetric() {},
    async persistCaptchaSolverAttempt(_context, input) {
      this.attempts.push(input);
      return {
        id: `attempt-${this.attempts.length}`,
        consultationId: "consultation-1",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        ...input
      };
    }
  };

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

  const primary = new TwoCaptchaProviderService();
  primary.isConfigured = () => true;
  primary.solveRecaptcha = async () => {
    throw new Error("ERROR_ZERO_BALANCE");
  };

  const fallback = new NopechaCaptchaProviderService();
  fallback.isConfigured = () => true;
  fallback.solveRecaptcha = async () => ({
    provider: "nopecha",
    requestId: "job-e2e",
    token: "automatic-token",
    latencyMs: 2100,
    pollingCount: 2,
    retriesUsed: 1,
    solveStatus: "TOKEN_RECEIVED"
  });
  const extensionFallback = {
    id: "nopecha_extension",
    isConfigured: () => false,
    solveRecaptcha: async () => {
      throw new Error("NopeCHA extension fixture must not be selected in this scenario");
    }
  };

  const orchestrator = new CaptchaOrchestratorService(
    new CaptchaProviderSelectorService(),
    new CaptchaProviderRegistryService(primary, fallback, extensionFallback),
    new GoianiaCaptchaEventsService(runtime),
    new CaptchaProviderMetricsService(runtime)
  );

  const result = await orchestrator.solveRecaptcha(context, {
    pageUrl: "https://www4.goiania.go.gov.br/sistemas/scarr/asp/scarr33000f0.asp",
    siteKey: "6LcAbCdEfGhIjKlMnOpQrStUvWxYz_123456"
  });

  assert.equal(result.provider, "nopecha");
  assert.equal(runtime.events.some((event) => event.type === "CAPTCHA_PROVIDER_FALLBACK"), true);
  assert.equal(runtime.attempts.length, 2);
});
