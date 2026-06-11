const test = require("node:test");
const assert = require("node:assert/strict");

const {
  GoianiaCaptchaEventsService,
  CaptchaOrchestratorService,
  CaptchaProviderMetricsService,
  CaptchaProviderRegistryService,
  CaptchaProviderSelectorService,
  NopechaCaptchaProviderService,
  NopechaExtensionProviderService,
  TwoCaptchaProviderService
} = require("../../providers/goiania/dist/index.js");

function createRuntimeStub() {
  return {
    events: [],
    metrics: [],
    attempts: [],
    async emitEvent(_context, input) {
      this.events.push(input);
    },
    async recordMetric(metricName) {
      this.metrics.push(metricName);
    },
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
}

const context = {
  consultationId: "consultation-1",
  tenantId: "tenant-1",
  workspaceId: "workspace-1",
  providerId: "provider-1",
  providerCode: "goiania",
  municipalRegistration: "1234567",
  correlationId: "corr-1",
  retryCount: 0
};

test("captcha orchestrator persists masked fallback attempts and provider events", async () => {
  process.env.CAPTCHA_PROVIDER_PRIMARY = "2captcha";
  process.env.CAPTCHA_PROVIDER_FALLBACK = "nopecha";
  process.env.CAPTCHA_PROVIDER_MAX_RETRIES = "1";
  process.env.TWOCAPTCHA_MAX_RETRIES = "1";
  process.env.CAPTCHA_PROVIDER_FAILOVER_ENABLED = "true";

  const runtime = createRuntimeStub();
  const events = new GoianiaCaptchaEventsService(runtime);
  const metrics = new CaptchaProviderMetricsService(runtime);
  const selector = new CaptchaProviderSelectorService();

  const primary = new TwoCaptchaProviderService();
  primary.isConfigured = () => true;
  primary.solveRecaptcha = async () => {
    throw new Error("ERROR_ZERO_BALANCE");
  };

  const fallback = new NopechaCaptchaProviderService();
  fallback.isConfigured = () => true;
  fallback.solveRecaptcha = async () => ({
    provider: "nopecha",
    requestId: "job-abc",
    token: "solver-token-secret",
    latencyMs: 1800,
    pollingCount: 3,
    retriesUsed: 1,
    solveStatus: "TOKEN_RECEIVED",
    metadata: {
      responsePayload: {
        data: "[masked]"
      }
    }
  });

  const extension = new NopechaExtensionProviderService(
    { async newExtensionPage() { throw new Error("not used"); } },
    events
  );
  extension.isConfigured = () => true;

  const registry = new CaptchaProviderRegistryService(primary, fallback, extension);
  const orchestrator = new CaptchaOrchestratorService(selector, registry, events, metrics);

  await orchestrator.solveRecaptcha(context, {
    pageUrl: "https://www4.goiania.go.gov.br/sistemas/scarr/asp/scarr33000f0.asp",
    siteKey: "6LcAbCdEfGhIjKlMnOpQrStUvWxYz_123456",
    cookies: "ASPSESSIONID=secret"
  });

  assert.equal(runtime.attempts.length, 2);
  assert.equal(runtime.attempts[1].metadata.responsePayload.data, "[masked]");
  assert.equal(runtime.events.some((event) => event.type === "CAPTCHA_PROVIDER_SELECTED"), true);
  assert.equal(runtime.events.some((event) => event.type === "CAPTCHA_PROVIDER_SWITCHED"), true);
  assert.equal(runtime.events.some((event) => event.type === "CAPTCHA_PROVIDER_FALLBACK"), true);
});
