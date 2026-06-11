const test = require("node:test");
const assert = require("node:assert/strict");

const {
  CaptchaRequiredProviderError,
  PROVIDER_ERROR_CATEGORIES,
  SelectorBrokenProviderError
} = require("../../packages/shared/dist/index.js");
const { ProviderErrorClassifierService } = require("../../apps/fiscal-worker/dist/services/policies/provider-error-classifier.service.js");
const { GoianiaConsultationParser } = require("../../providers/goiania/dist/browser/parsers/consultation.parser.js");

test("GoianiaConsultationParser converts extracted portal payload into provider result", () => {
  const parser = new GoianiaConsultationParser();
  const result = parser.parse(
    {
      consultationId: "consultation-1",
      tenantId: "tenant-1",
      workspaceId: "workspace-1",
      providerId: "provider-1",
      providerCode: "goiania",
      municipalRegistration: "10404401360133",
      correlationId: "corr-1",
      retryCount: 0
    },
    {
      ownerName: "Contribuinte Exemplo",
      registration: "104.044.0136.0133",
      validityDate: "24/05/2026",
      debts: [
        {
          description: "IPTU",
          year: 2025,
          installment: 1,
          dueDate: "24/05/2026",
          principalAmount: 1000,
          additionalAmount: 200,
          totalAmount: 1200
        }
      ]
    }
  );

  assert.equal(result.metadata.mode, "real");
  assert.equal(result.responsePayload.ownerName, "Contribuinte Exemplo");
  assert.equal(result.responsePayload.debts[0].type, "IPTU");
  assert.equal(result.responsePayload.debts[0].principalAmount, 1000);
  assert.equal(result.responsePayload.debts[0].amount, 1200);
});

test("ProviderErrorClassifier classifies Goiânia captcha and selector failures", () => {
  const classifier = new ProviderErrorClassifierService();

  assert.deepEqual(classifier.classify(new CaptchaRequiredProviderError("captcha")), {
    category: PROVIDER_ERROR_CATEGORIES.CAPTCHA_REQUIRED,
    retryable: false,
    reason: "captcha",
    fatal: true
  });

  assert.deepEqual(classifier.classify(new SelectorBrokenProviderError("selector")), {
    category: PROVIDER_ERROR_CATEGORIES.SELECTOR_BROKEN,
    retryable: false,
    reason: "selector",
    fatal: true
  });
});
