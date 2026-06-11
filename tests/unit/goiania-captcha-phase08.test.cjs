const test = require("node:test");
const assert = require("node:assert/strict");

const {
  GoianiaCaptchaEventsService,
  GoianiaCaptchaSitekeyService,
  GoianiaCaptchaTokenManagerService,
  CaptchaOrchestratorService,
  CaptchaProviderRegistryService,
  CaptchaProviderSelectorService,
  NopechaCaptchaProviderService,
  NopechaExtensionProviderService,
  TwoCaptchaBootstrapService,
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

test("GoianiaCaptchaSitekeyService extracts and validates sitekey from HTML", () => {
  const runtime = createRuntimeStub();
  const events = new GoianiaCaptchaEventsService(runtime);
  const service = new GoianiaCaptchaSitekeyService(events, {
    async captureScreenshot() {},
    async captureHtml() {}
  });

  const detection = service.extractFromHtml(`
    <div class="g-recaptcha" data-sitekey="6LcAbCdEfGhIjKlMnOpQrStUvWxYz_123456"></div>
    <textarea name="g-recaptcha-response"></textarea>
  `);

  assert.equal(detection.detected, true);
  assert.equal(service.validateSiteKey(detection.siteKey), true);
  assert.equal(detection.hasResponseField, true);
});

test("GoianiaCaptchaTokenManagerService expires and invalidates tokens", () => {
  let now = 1_000;
  const service = new GoianiaCaptchaTokenManagerService();
  service.nowProvider = () => now;

  service.issueToken({
    consultationId: "consultation-1",
    siteKey: "site-key",
    token: "token-value",
    ttlMs: 100
  });

  assert.equal(service.getActiveToken("consultation-1").token, "token-value");
  now = 1_101;
  assert.equal(service.getActiveToken("consultation-1"), null);
});

test("CaptchaProviderSelectorService validates configured providers", () => {
  process.env.CAPTCHA_PROVIDER_PRIMARY = "2captcha";
  process.env.CAPTCHA_PROVIDER_FALLBACK = "nopecha_extension";
  process.env.TWOCAPTCHA_TIMEOUT_MS = "180000";
  process.env.TWOCAPTCHA_MAX_RETRIES = "2";
  process.env.CAPTCHA_PROVIDER_FAILOVER_ENABLED = "true";

  const selector = new CaptchaProviderSelectorService();
  const selection = selector.resolveSelection();

  assert.equal(selection.primary, "2captcha");
  assert.equal(selection.fallback, "nopecha_extension");
  assert.equal(selection.timeoutMs, 180000);
  assert.equal(selection.failoverEnabled, true);
});

test("TwoCaptchaBootstrapService aborts with explicit error when primary is 2captcha and API key is missing", async () => {
  delete process.env.TWOCAPTCHA_API_KEY;
  delete process.env.TWO_CAPTCHA_API_KEY;
  process.env.CAPTCHA_PROVIDER_PRIMARY = "2captcha";
  process.env.CAPTCHA_PROVIDER_FALLBACK = "nopecha_extension";
  process.env.TWOCAPTCHA_TIMEOUT_MS = "180000";
  process.env.TWOCAPTCHA_POLLING_INTERVAL_MS = "5000";
  process.env.TWOCAPTCHA_MAX_RETRIES = "2";

  const runtime = createRuntimeStub();
  const events = new GoianiaCaptchaEventsService(runtime);
  const service = new TwoCaptchaBootstrapService(new CaptchaProviderSelectorService(), events);

  await assert.rejects(() => service.assertReady(context), /TWOCAPTCHA_API_KEY_MISSING/);
  assert.equal(runtime.events.some((event) => event.type === "TWOCAPTCHA_API_KEY_MISSING"), true);
});

test("TwoCaptchaBootstrapService accepts legacy alias without changing the official env name", async () => {
  delete process.env.TWOCAPTCHA_API_KEY;
  process.env.TWO_CAPTCHA_API_KEY = "alias-key";
  process.env.CAPTCHA_PROVIDER_PRIMARY = "2captcha";
  process.env.CAPTCHA_PROVIDER_FALLBACK = "nopecha_extension";
  process.env.TWOCAPTCHA_TIMEOUT_MS = "180000";
  process.env.TWOCAPTCHA_POLLING_INTERVAL_MS = "5000";
  process.env.TWOCAPTCHA_MAX_RETRIES = "2";

  const runtime = createRuntimeStub();
  const events = new GoianiaCaptchaEventsService(runtime);
  const service = new TwoCaptchaBootstrapService(new CaptchaProviderSelectorService(), events);
  const config = await service.assertReady(context);

  assert.equal(config.apiKeySource, "TWO_CAPTCHA_API_KEY");
  assert.equal(runtime.events.some((event) => event.type === "TWOCAPTCHA_PROVIDER_READY"), true);
  delete process.env.TWO_CAPTCHA_API_KEY;
});

test("CaptchaOrchestratorService falls back from 2captcha to nopecha", async () => {
  process.env.CAPTCHA_PROVIDER_PRIMARY = "2captcha";
  process.env.CAPTCHA_PROVIDER_FALLBACK = "nopecha";
  process.env.CAPTCHA_PROVIDER_MAX_RETRIES = "1";
  process.env.TWOCAPTCHA_MAX_RETRIES = "1";
  process.env.CAPTCHA_PROVIDER_FAILOVER_ENABLED = "true";

  const runtime = createRuntimeStub();
  const events = new GoianiaCaptchaEventsService(runtime);
  const selector = new CaptchaProviderSelectorService();
  const primary = new TwoCaptchaProviderService();
  primary.solveRecaptcha = async () => {
    throw new Error("ERROR_ZERO_BALANCE");
  };
  primary.isConfigured = () => true;

  const fallback = new NopechaCaptchaProviderService();
  fallback.solveRecaptcha = async () => ({
    provider: "nopecha",
    requestId: "job-2",
    token: "fallback-token",
    latencyMs: 1500,
    pollingCount: 2,
    retriesUsed: 1,
    solveStatus: "TOKEN_RECEIVED"
  });
  fallback.isConfigured = () => true;

  const extension = new NopechaExtensionProviderService(
    { async newExtensionPage() { throw new Error("not used"); } },
    events
  );
  extension.isConfigured = () => true;
  const registry = new CaptchaProviderRegistryService(primary, fallback, extension);
  const metrics = new (require("../../providers/goiania/dist/index.js").CaptchaProviderMetricsService)(runtime);
  const orchestrator = new CaptchaOrchestratorService(selector, registry, events, metrics);

  const result = await orchestrator.solveRecaptcha(context, {
    pageUrl: "https://example.com",
    siteKey: "6LcAbCdEfGhIjKlMnOpQrStUvWxYz_123456"
  });

  assert.equal(result.provider, "nopecha");
  assert.equal(runtime.events.some((event) => event.type === "CAPTCHA_PROVIDER_FALLBACK"), true);
  assert.equal(runtime.attempts.length, 2);
});

test("NopechaExtensionProviderService detects token from Playwright extension page", async () => {
  const runtime = createRuntimeStub();
  const events = new GoianiaCaptchaEventsService(runtime);
  process.env.NOPECHA_EXTENSION_PATH = process.cwd();
  process.env.NOPECHA_EXTENSION_USER_DATA_DIR = "storage/browser-profiles/nopecha-tests";
  process.env.NOPECHA_EXTENSION_TIMEOUT_MS = "5000";

  let tokenReads = 0;
  const provider = new NopechaExtensionProviderService(
    {
      async newExtensionPage() {
        return {
          context: {
            serviceWorkers() {
              return [{}];
            },
            async close() {}
          },
          page: {
            async goto() {},
            async bringToFront() {},
            async waitForTimeout() {},
            async evaluate() {
              tokenReads += 1;
              if (tokenReads === 1) {
                return {
                  token: "",
                  source: "textarea"
                };
              }
              return {
                token: "token-from-extension-abcdefghijklmnopqrstuvwxyz012345",
                source: "grecaptcha.getResponse"
              };
            }
          },
          async finalizeArtifacts() {}
        };
      }
    },
    events
  );

  const result = await provider.solveRecaptcha(context, {
    pageUrl: "https://example.com",
    siteKey: "6LcAbCdEfGhIjKlMnOpQrStUvWxYz_123456"
  }, {
    timeoutMs: 5000,
    maxRetries: 1
  });

  assert.equal(result.provider, "nopecha_extension");
  assert.equal(result.token.startsWith("token-from-extension"), true);
  assert.equal(runtime.events.some((event) => event.type === "NOPECHA_EXTENSION_TOKEN_DETECTED"), true);
});
