const test = require("node:test");
const assert = require("node:assert/strict");
require("../../apps/fiscal-gateway-api/node_modules/reflect-metadata/Reflect.js");

const { plainToInstance } = require("../../apps/fiscal-gateway-api/node_modules/class-transformer");
const { validateSync } = require("../../apps/fiscal-gateway-api/node_modules/class-validator");
const { DebtNormalizationService } = require("../../apps/fiscal-worker/dist/services/normalization/debt-normalization.service.js");
const { ProvidersRegistry } = require("../../apps/fiscal-worker/dist/services/providers.registry.js");
const { AparecidaProvider, AparecidaDebtMapper } = require("../../providers/aparecida/dist/index.js");
const { GoianiaProvider } = require("../../providers/goiania/dist/goiania.provider.js");
const { CreateConsultationDto } = require("../../apps/fiscal-gateway-api/dist/domains/consultations/dto/create-consultation.dto.js");
const {
  CONSULTATION_STATUSES,
  canTransitionConsultationStatus,
  nextRetryStatus
} = require("../../packages/shared/dist/index.js");

test("DebtNormalizationService converts provider payload into canonical debts", () => {
  const service = new DebtNormalizationService();
  const normalized = service.normalize({
    responsePayload: {
      provider: "goiania",
      debts: [
        {
          type: "IPTU",
          year: 2025,
          amount: 1200
        }
      ]
    }
  });

  assert.equal(normalized.length, 1);
  assert.deepEqual(normalized[0], {
    debtType: "IPTU",
    debtYear: 2025,
    debtReference: "IPTU-2025",
    principalAmount: 1200,
    penaltyAmount: 0,
    interestAmount: 0,
    totalAmount: 1200,
    metadata: {
      sourceProvider: "goiania"
    }
  });
});

test("ProvidersRegistry resolves registered providers dynamically", () => {
  const provider = new GoianiaProvider();
  const aparecidaProvider = new AparecidaProvider(
    { async bootstrap() { return { token: "public-token", moduleCode: "24", login: null, bootstrapAt: new Date().toISOString() }; } },
    {
      async carregarAtributos() { return {}; },
      async pesquisarContribuintes() { return []; }
    },
    {},
    new AparecidaDebtMapper()
  );
  const registry = new ProvidersRegistry([provider, aparecidaProvider]);

  registry.onModuleInit();

  assert.equal(registry.get("goiania"), provider);
  assert.equal(registry.get("aparecida"), aparecidaProvider);
  assert.throws(() => registry.get("unknown"), /not registered/);
});

test("Consultation lifecycle helpers enforce retry and terminal transitions", () => {
  assert.equal(nextRetryStatus(1, 3), CONSULTATION_STATUSES.RETRYING);
  assert.equal(nextRetryStatus(3, 3), CONSULTATION_STATUSES.FAILED);
  assert.equal(
    canTransitionConsultationStatus(CONSULTATION_STATUSES.QUEUED, CONSULTATION_STATUSES.PROCESSING),
    true
  );
  assert.equal(
    canTransitionConsultationStatus(CONSULTATION_STATUSES.SUCCESS, CONSULTATION_STATUSES.PROCESSING),
    false
  );
});

test("CreateConsultationDto validates mandatory provider and municipal registration", () => {
  const dto = plainToInstance(CreateConsultationDto, {
    providerCode: "",
    municipalRegistration: ""
  });
  const errors = validateSync(dto);

  assert.ok(errors.length >= 2);
});
