const test = require("node:test");
const assert = require("node:assert/strict");

const {
  RetryableProviderError,
  BlockedProviderError,
  TimeoutProviderError,
  PROVIDER_ERROR_CATEGORIES
} = require("../../packages/shared/dist/index.js");
const { ProviderErrorClassifierService } = require("../../apps/fiscal-worker/dist/services/policies/provider-error-classifier.service.js");
const { ProviderPolicyService } = require("../../apps/fiscal-worker/dist/services/policies/provider-policy.service.js");
const { PayloadMaskingService } = require("../../apps/fiscal-gateway-api/dist/services/masking/payload-masking.service.js");
const { DistributedLockService } = require("../../apps/fiscal-worker/dist/services/locking/distributed-lock.service.js");

test("ProviderErrorClassifier classifies retryable, blocking and timeout errors", () => {
  const classifier = new ProviderErrorClassifierService();

  assert.deepEqual(classifier.classify(new RetryableProviderError("retry")), {
    category: PROVIDER_ERROR_CATEGORIES.RETRYABLE,
    retryable: true,
    reason: "retry",
    fatal: false
  });

  assert.deepEqual(classifier.classify(new BlockedProviderError("blocked")), {
    category: PROVIDER_ERROR_CATEGORIES.BLOCKING,
    retryable: false,
    reason: "blocked",
    fatal: true
  });

  assert.deepEqual(classifier.classify(new TimeoutProviderError("timeout")), {
    category: PROVIDER_ERROR_CATEGORIES.TIMEOUT,
    retryable: true,
    reason: "timeout",
    fatal: false
  });
});

test("ProviderPolicyService returns provider-aware policy for goiania", () => {
  const policyService = new ProviderPolicyService();
  const policy = policyService.getPolicy("goiania");
  const expectedTimeoutMs = 300000 + 5000 + 5000;

  assert.equal(policy.providerCode, "goiania");
  assert.equal(policy.retryLimit, 2);
  assert.equal(policy.retryBackoffMs, 1000);
  assert.equal(policy.timeoutMs, expectedTimeoutMs);
  assert.equal(policy.staleAfterMs, 60000);
  assert.equal(policy.cooldownMs, 5000);
  assert.ok(policy.retryableErrors.includes("SESSION_EXPIRED"));
  assert.ok(policy.lockLeaseMs > 0);
});

test("ProviderPolicyService returns conservative policy for aparecida", () => {
  const policyService = new ProviderPolicyService();
  const policy = policyService.getPolicy("aparecida");
  const expectedTimeoutMs = Number(process.env.APARECIDA_PROVIDER_TIMEOUT_MS ?? "240000");

  assert.equal(policy.providerCode, "aparecida");
  assert.equal(policy.retryLimit, 2);
  assert.equal(policy.retryBackoffMs, 3000);
  assert.equal(policy.timeoutMs, expectedTimeoutMs);
  assert.equal(policy.staleAfterMs, 120000);
  assert.deepEqual(policy.retryableErrors, [
    "PORTAL_TIMEOUT",
    "PORTAL_UNAVAILABLE",
    "NETWORK_ERROR",
    "SESSION_EXPIRED",
    "TOKEN_EXPIRED"
  ]);
  assert.deepEqual(policy.nonRetryableErrors, [
    "taxpayer_not_found",
    "no_open_debts",
    "invalid_document",
    "blocked_by_municipality"
  ]);
});

test("PayloadMaskingService masks nested sensitive payload fields", () => {
  const service = new PayloadMaskingService();
  const masked = service.mask({
    authorization: "Bearer abcdefghijkl",
    nested: {
      token: "super-secret-token",
      cookie: "session-cookie-value"
    },
    plain: "visible"
  });

  assert.equal(masked.authorization.includes("***"), true);
  assert.equal(masked.nested.token.includes("***"), true);
  assert.equal(masked.nested.cookie.includes("***"), true);
  assert.equal(masked.plain, "visible");
});

test("DistributedLockService acquires, renews and releases redis locks", async () => {
  process.env.REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:6379";
  const service = new DistributedLockService();
  const key = `test-lock-${Date.now()}`;
  const token = "token-1";

  assert.equal(await service.acquire(key, token, 3000), true);
  assert.equal(await service.acquire(key, "token-2", 3000), false);
  assert.equal(await service.renew(key, token, 3000), true);
  assert.equal(await service.release(key, token), true);

  await service.onModuleDestroy();
});
