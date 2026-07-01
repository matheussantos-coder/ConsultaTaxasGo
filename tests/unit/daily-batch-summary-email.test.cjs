const test = require("node:test");
const assert = require("node:assert/strict");

const {
  normalizeDailyBatchError,
  renderDailyBatchSummary,
  resolveDailyBatchSummaryRecipients
} = require("../../packages/shared/dist/lib/daily-batch-summary-email.js");

function baseInput(items) {
  return {
    batchId: "batch-1",
    scheduledFor: new Date("2026-07-01T12:00:00.000Z"),
    startedAt: new Date("2026-07-01T12:00:01.000Z"),
    finishedAt: new Date("2026-07-01T12:10:00.000Z"),
    status: "COMPLETED_WITH_ERRORS",
    totalItems: items.length,
    successCount: items.filter((item) => item.status === "SUCCESS").length,
    failedCount: items.filter((item) => item.status === "FAILED").length,
    timeoutCount: items.filter((item) => item.status === "TIMEOUT").length,
    manualReviewCount: items.filter((item) => item.status === "MANUAL_REVIEW_REQUIRED").length,
    skippedCount: items.filter((item) => item.status === "SKIPPED").length,
    pendingCount: items.filter((item) => item.status === "PENDING").length,
    items
  };
}

function item(overrides) {
  return {
    clientName: "Cliente Seguro",
    provider: "goiania",
    city: "Goiânia",
    municipalRegistrationMasked: "57***86",
    status: "SUCCESS",
    consultationId: "consultation-id",
    errorCode: null,
    errorMessage: null,
    manualReviewRequired: false,
    debtsCount: 2,
    pdfEmitted: true,
    ...overrides
  };
}

const options = { includeSuccess: true, includeErrors: true, includeSkipped: true };

test("gera resumo com sucessos, debitos e PDF", () => {
  const rendered = renderDailyBatchSummary(baseInput([item({})]), options);
  assert.match(rendered.bodyText, /Sucessos:/);
  assert.match(rendered.bodyText, /Débitos encontrados: 2/);
  assert.match(rendered.bodyText, /PDF emitido: sim/);
});

test("gera resumo com falhas e mensagem normalizada", () => {
  const rendered = renderDailyBatchSummary(baseInput([item({ status: "TIMEOUT", errorCode: "GOIANIA_DEBT_DETAIL_RESPONSE_TIMEOUT", manualReviewRequired: true })]), options);
  assert.match(rendered.bodyText, /portal de Goiânia não retornou/);
  assert.match(rendered.bodyText, /Revisão manual: sim/);
});

test("gera resumo com clientes nao consultados", () => {
  const rendered = renderDailyBatchSummary(baseInput([item({ status: "SKIPPED", errorCode: "ACTIVE_CONSULTATION_EXISTS" })]), options);
  assert.match(rendered.bodyText, /Não consultados:/);
  assert.match(rendered.bodyText, /já existe uma consulta em andamento/);
});

test("normaliza erros conhecidos e desconhecidos", () => {
  assert.equal(normalizeDailyBatchError("CAPTCHA_TIMEOUT").stage, "captcha");
  assert.equal(normalizeDailyBatchError("anything_new").code, "ANYTHING_NEW");
  assert.match(normalizeDailyBatchError("anything_new").message, /Erro inesperado/);
});

test("Wesley nao recebe enquanto nao estiver explicitamente em TO", () => {
  const recipients = resolveDailyBatchSummaryRecipients({
    DAILY_BATCH_SUMMARY_EMAIL_TO: "matheus.santos@imobi.tech",
    DAILY_BATCH_SUMMARY_EMAIL_PRODUCTION_TO: "wesley.rodrigues@imobi.tech,matheus.santos@imobi.tech",
    EMAIL_TEST_MODE: "true",
    EMAIL_TEST_RECIPIENT: "matheus.santos@imobi.tech",
    EMAIL_ALLOW_REAL_RECIPIENTS: "false"
  });
  assert.deepEqual(recipients.to, ["matheus.santos@imobi.tech"]);
  assert.equal(recipients.to.includes("wesley.rodrigues@imobi.tech"), false);
});

test("servico do endpoint manual gera e registra resumo", async () => {
  const { DailyBatchSummaryEmailOperationsService } = require("../../apps/fiscal-gateway-api/dist/modules/operations/daily-batch-summary-email.service.js");
  const previous = {
    delivery: process.env.EMAIL_DELIVERY_MODE,
    testMode: process.env.EMAIL_TEST_MODE,
    testRecipient: process.env.EMAIL_TEST_RECIPIENT,
    to: process.env.DAILY_BATCH_SUMMARY_EMAIL_TO
  };
  Object.assign(process.env, {
    EMAIL_DELIVERY_MODE: "dry-run",
    EMAIL_TEST_MODE: "true",
    EMAIL_TEST_RECIPIENT: "matheus.santos@imobi.tech",
    DAILY_BATCH_SUMMARY_EMAIL_TO: "matheus.santos@imobi.tech"
  });
  const updates = [];
  const prisma = {
    dailyBatchRun: {
      findFirst: async () => ({
        ...baseInput([]), tenantId: "tenant", workspaceId: "workspace", items: []
      })
    },
    dailyBatchSummaryEmail: {
      create: async ({ data }) => ({ id: "attempt-1", generatedAt: new Date(), sentAt: null, providerMessageId: null, errorCode: null, errorMessage: null, ...data }),
      update: async ({ data }) => {
        updates.push(data);
        return { id: "attempt-1", generatedAt: new Date(), subject: "Resumo", automatic: false, providerMessageId: null, errorCode: null, errorMessage: null, ...data };
      }
    }
  };
  try {
    const result = await new DailyBatchSummaryEmailOperationsService(prisma).send({ batchId: "batch-1", tenantId: "tenant", workspaceId: "workspace" });
    assert.equal(result.success, true);
    assert.equal(result.status, "DRY_RUN");
    assert.deepEqual(updates[0].toEmails, ["matheus.santos@imobi.tech"]);
  } finally {
    for (const [key, value] of Object.entries({ EMAIL_DELIVERY_MODE: previous.delivery, EMAIL_TEST_MODE: previous.testMode, EMAIL_TEST_RECIPIENT: previous.testRecipient, DAILY_BATCH_SUMMARY_EMAIL_TO: previous.to })) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});
