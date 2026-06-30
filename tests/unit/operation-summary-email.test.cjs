const test = require("node:test");
const assert = require("node:assert/strict");
require("reflect-metadata/Reflect.js");
require("ts-node").register({
  transpileOnly: true,
  compilerOptions: {
    module: "commonjs",
    moduleResolution: "node"
  }
});

const {
  buildDailySummaryEmail,
  buildDailyEmailSummary,
  toFriendlyBatchStatus
} = require("../../apps/fiscal-worker/src/services/daily-batch/operation-summary-email.util.ts");
const {
  OperationNotificationService
} = require("../../apps/fiscal-worker/src/services/daily-batch/operation-notification.service.ts");

function createInput(overrides = {}) {
  return {
    date: "2026-06-27",
    globalStatus: "COMPLETED_WITH_FAILURES",
    executionOrder: ["APARECIDA_DE_GOIANIA", "GOIANIA"],
    reportPath: "/app/docs/release/daily/RELATORIO_DIARIO_TAXAS_2026-06-27.md",
    municipalities: [
      {
        cityCode: "APARECIDA_DE_GOIANIA",
        status: "COMPLETED",
        stats: {
          loaded: 3,
          eligible: 3,
          consulted: 3,
          noDebts: 0,
          withDebts: 3,
          pdfValid: 3,
          sent: 3,
          simulatedDispatches: 3,
          blocked: 0,
          ignored: 0,
          errors: 0
        },
        failureTypes: {},
        errors: []
      },
      {
        cityCode: "GOIANIA",
        status: "GOIANIA_FATAL_PROVIDER_ERROR",
        stats: {
          loaded: 3,
          eligible: 3,
          consulted: 0,
          noDebts: 0,
          withDebts: 0,
          pdfValid: 0,
          sent: 0,
          simulatedDispatches: 0,
          blocked: 3,
          ignored: 0,
          errors: 1
        },
        failureTypes: {
          GOIANIA_FATAL_PROVIDER_ERROR: 1
        },
        errors: [
          {
            errorMessage: "DNS lookup failed"
          }
        ]
      }
    ],
    expectedTotals: {
      eligible: 6,
      consulted: 3,
      sent: 3,
      errors: 1
    },
    ...overrides
  };
}

test("traduz status tecnicos para mensagens amigaveis", () => {
  assert.equal(toFriendlyBatchStatus("COMPLETED"), "\u2705 Concluido com sucesso");
  assert.equal(toFriendlyBatchStatus("COMPLETED_WITH_FAILURES"), "\u26a0\ufe0f Concluido com falhas");
  assert.equal(toFriendlyBatchStatus("FAILED"), "\u274c Falha critica");
  assert.equal(toFriendlyBatchStatus("GOIANIA_FATAL_PROVIDER_ERROR"), "\u274c Erro critico no provider de Goiania");
  assert.equal(toFriendlyBatchStatus("APARECIDA_DE_GOIANIA_FATAL_PROVIDER_ERROR"), "\u274c Erro critico no provider de Aparecida");
  assert.equal(toFriendlyBatchStatus("APARECIDA_BOOTSTRAP_HTTP_503"), "\u26a0\ufe0f Portal de Aparecida indisponivel");
  assert.equal(toFriendlyBatchStatus("UNKNOWN_STATUS"), "\u26a0\ufe0f Verificar execucao");
});

test("resume providerUnavailable de Aparecida com affectedClients sem parecer falha por cliente", () => {
  const email = buildDailySummaryEmail(createInput({
    municipalities: [
      {
        cityCode: "APARECIDA_DE_GOIANIA",
        status: "APARECIDA_BOOTSTRAP_HTTP_503",
        stats: {
          loaded: 29,
          eligible: 29,
          enqueued: 0,
          started: 0,
          completed: 0,
          requeued: 0,
          pendingWindow: 0,
          windowBusyRequeues: 0,
          consulted: 0,
          noDebts: 0,
          withDebts: 0,
          pdfValid: 0,
          sent: 0,
          simulatedDispatches: 0,
          blocked: 0,
          ignored: 0,
          errors: 1,
          failed: 0,
          stale: 0,
          timedOut: 0
        },
        failureTypes: {
          APARECIDA_BOOTSTRAP_HTTP_503: 1
        },
        errors: [
          {
            errorCode: "APARECIDA_BOOTSTRAP_HTTP_503",
            errorMessage: "Portal de Aparecida indisponivel no momento da execucao",
            providerUnavailable: true,
            affectedClients: 29
          }
        ]
      },
      {
        cityCode: "GOIANIA",
        status: "SKIPPED",
        stats: {}
      }
    ]
  }));

  assert.match(email.bodyText, /Portal de Aparecida indisponivel/);
  assert.match(email.bodyHtml, /Portal de Aparecida indisponivel/);
  assert.match(email.bodyText, /Enfileirados: 0/);
});

test("gera assunto amigavel para completed", () => {
  const email = buildDailySummaryEmail(createInput({ globalStatus: "COMPLETED" }));
  assert.equal(email.subject, "[Operacao] Resumo diario • 2026-06-27 • \u2705 Sucesso");
});

test("gera assunto amigavel para completed_with_failures", () => {
  const email = buildDailySummaryEmail(createInput({ globalStatus: "COMPLETED_WITH_FAILURES" }));
  assert.equal(email.subject, "[Operacao] Resumo diario • 2026-06-27 • \u26a0\ufe0f Concluido com falhas");
});

test("gera assunto amigavel para failed", () => {
  const email = buildDailySummaryEmail(createInput({ globalStatus: "FAILED" }));
  assert.equal(email.subject, "[Operacao] Resumo diario • 2026-06-27 • \u274c Falha critica");
});

test("separa as prefeituras em blocos diferentes e inclui detalhes tecnicos", () => {
  const email = buildDailySummaryEmail(createInput());
  assert.match(email.bodyText, /Aparecida de Goiania/);
  assert.match(email.bodyText, /Goiania/);
  assert.match(email.bodyText, /Detalhe tecnico:/);
  assert.match(email.bodyText, /GOIANIA_FATAL_PROVIDER_ERROR/);
  assert.match(email.bodyHtml, /Aparecida de Goiania/);
  assert.match(email.bodyHtml, /Goiania/);
  assert.match(email.bodyHtml, /Detalhes tecnicos/);
  assert.match(email.bodyHtml, /DNS lookup failed/);
});

test("calcula totais consolidados a partir das prefeituras", () => {
  const summary = buildDailyEmailSummary(createInput());
  assert.equal(summary.totals.loaded, 6);
  assert.equal(summary.totals.eligible, 6);
  assert.equal(summary.totals.consulted, 3);
  assert.equal(summary.totals.withDebts, 3);
  assert.equal(summary.totals.validPdf, 3);
  assert.equal(summary.totals.sent, 3);
  assert.equal(summary.totals.blocked, 3);
  assert.equal(summary.totals.ignored, 0);
  assert.equal(summary.totals.errors, 1);
});

test("inclui o caminho do relatorio completo", () => {
  const email = buildDailySummaryEmail(createInput());
  assert.match(email.bodyText, /RELATORIO_DIARIO_TAXAS_2026-06-27\.md/);
  assert.match(email.bodyHtml, /RELATORIO_DIARIO_TAXAS_2026-06-27\.md/);
});

test("faz fallback quando alguma prefeitura nao tiver dados", () => {
  const email = buildDailySummaryEmail(createInput({
    municipalities: [
      {
        cityCode: "APARECIDA_DE_GOIANIA",
        status: "COMPLETED",
        stats: {
          loaded: 1,
          eligible: 1,
          consulted: 1,
          noDebts: 1,
          withDebts: 0,
          pdfValid: 0,
          sent: 0,
          simulatedDispatches: 0,
          blocked: 0,
          ignored: 0,
          errors: 0
        }
      }
    ]
  }));

  assert.match(email.bodyText, /Goiania/);
  assert.match(email.bodyText, /Status: \u23ed\ufe0f Ignorado/);
});

test("inclui warning quando ha divergencia nos totais consolidados", () => {
  const summary = buildDailyEmailSummary(createInput({
    expectedTotals: {
      eligible: 999,
      consulted: 3,
      sent: 2,
      errors: 0
    }
  }));

  assert.equal(summary.warnings.length, 3);
  const email = buildDailySummaryEmail(createInput({
    expectedTotals: {
      eligible: 999,
      consulted: 3,
      sent: 2,
      errors: 0
    }
  }));
  assert.match(email.bodyText, /Atencao: foram detectadas divergencias/);
  assert.match(email.bodyHtml, /Foram detectadas divergencias nos totais consolidados/);
});

test("sendSummary envia multipart alternative quando ha HTML", async () => {
  const previous = {
    enabled: process.env.OPERATION_SUMMARY_EMAIL_ENABLED,
    recipient: process.env.OPERATION_SUMMARY_EMAIL,
    token: process.env.LOCAWEB_SMTP_TOKEN,
    from: process.env.EMAIL_FROM_ADDRESS,
    baseUrl: process.env.LOCAWEB_SMTP_API_BASE_URL,
    fetch: global.fetch
  };

  process.env.OPERATION_SUMMARY_EMAIL_ENABLED = "true";
  process.env.OPERATION_SUMMARY_EMAIL = "operacao@example.com";
  process.env.LOCAWEB_SMTP_TOKEN = "token";
  process.env.EMAIL_FROM_ADDRESS = "no-reply@example.com";
  process.env.LOCAWEB_SMTP_API_BASE_URL = "https://api.example.com";

  let request = null;
  global.fetch = async (url, init) => {
    request = {
      url,
      init,
      body: JSON.parse(init.body)
    };
    return {
      status: 201,
      headers: {
        get(name) {
          return name.toLowerCase() === "location" ? "https://api.example.com/v1/messages/123" : null;
        }
      }
    };
  };

  try {
    const service = new OperationNotificationService();
    const result = await service.sendSummary({
      subject: "Resumo",
      bodyText: "Resumo em texto",
      bodyHtml: "<p>Resumo em html</p>"
    });

    assert.equal(result.sent, true);
    assert.equal(result.providerMessageId, "123");
    assert.equal(request.url, "https://api.example.com/v1/messages");
    assert.match(request.body.body, /Resumo em texto/);
    assert.match(request.body.body, /<p>Resumo em html<\/p>/);
    assert.match(request.body.headers["Content-Type"], /multipart\/alternative/);
    assert.equal(request.body.headers["MIME-Version"], "1.0");
  } finally {
    process.env.OPERATION_SUMMARY_EMAIL_ENABLED = previous.enabled;
    process.env.OPERATION_SUMMARY_EMAIL = previous.recipient;
    process.env.LOCAWEB_SMTP_TOKEN = previous.token;
    process.env.EMAIL_FROM_ADDRESS = previous.from;
    process.env.LOCAWEB_SMTP_API_BASE_URL = previous.baseUrl;
    global.fetch = previous.fetch;
  }
});
