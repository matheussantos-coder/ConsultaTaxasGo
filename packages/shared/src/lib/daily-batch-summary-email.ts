export type DailyBatchSummaryItem = {
  clientName: string;
  provider: string;
  city: string | null;
  municipalRegistrationMasked: string;
  status: string;
  consultationId: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  manualReviewRequired: boolean;
  debtsCount: number;
  pdfEmitted: boolean;
};

export type DailyBatchSummaryInput = {
  batchId: string;
  scheduledFor: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
  status: string;
  totalItems: number;
  successCount: number;
  failedCount: number;
  timeoutCount: number;
  manualReviewCount: number;
  skippedCount: number;
  pendingCount: number;
  items: DailyBatchSummaryItem[];
  homologation?: boolean;
};

export type NormalizedDailyBatchError = {
  code: string;
  stage: string;
  message: string;
  recommendedAction: string;
};

export type DailyBatchSummaryRender = {
  subject: string;
  bodyText: string;
  metadata: {
    successIncluded: number;
    errorsIncluded: number;
    skippedIncluded: number;
  };
};

export type DailyBatchSummaryDeliveryResult = {
  status: "DRY_RUN" | "SENT";
  providerCalled: boolean;
  providerName: string;
  providerMessageId: string | null;
  providerHttpStatus: number | null;
  sentAt: Date | null;
};

const ERROR_CATALOG: Record<string, Omit<NormalizedDailyBatchError, "code">> = {
  GOIANIA_DEBT_DETAIL_RESPONSE_TIMEOUT: {
    stage: "detalhamento dos débitos",
    message: "O portal de Goiânia não retornou a resposta esperada no tempo limite. Reprocessar manualmente ou tentar novamente mais tarde.",
    recommendedAction: "reprocessar manualmente ou aguardar o portal"
  },
  CAPTCHA_TIMEOUT: {
    stage: "captcha",
    message: "O captcha não foi resolvido dentro do prazo.",
    recommendedAction: "revisar captcha e reprocessar manualmente"
  },
  PROVIDER_UNAVAILABLE: {
    stage: "acesso ao portal",
    message: "O portal municipal aparenta estar indisponível.",
    recommendedAction: "aguardar o portal e reprocessar manualmente"
  },
  INVALID_PROVIDER_ACCOUNT: {
    stage: "validação do cadastro municipal",
    message: "A configuração municipal do cliente está incompleta ou inválida.",
    recommendedAction: "verificar cadastro e inscrição municipal"
  },
  ACCOUNT_MISSING: {
    stage: "validação do cadastro municipal",
    message: "O cliente não possui uma conta municipal ativa vinculada ao lote.",
    recommendedAction: "verificar cadastro e conta municipal"
  },
  PDF_NOT_EMITTED: {
    stage: "emissão do documento",
    message: "A consulta foi executada, mas o PDF não foi emitido.",
    recommendedAction: "reprocessar manualmente e verificar o portal"
  },
  ACTIVE_CONSULTATION_EXISTS: {
    stage: "enfileiramento",
    message: "O cliente não foi consultado neste lote porque já existe uma consulta em andamento.",
    recommendedAction: "aguardar a consulta existente"
  },
  PROVIDER_BATCH_WAIT_TIMEOUT: {
    stage: "processamento do provider",
    message: "O lote excedeu o tempo máximo de espera pelo portal municipal.",
    recommendedAction: "verificar o portal e reprocessar manualmente"
  },
  BATCH_INTERRUPTED: {
    stage: "execução do lote",
    message: "O lote foi interrompido antes desta consulta.",
    recommendedAction: "reprocessar manualmente"
  },
  UNKNOWN_ERROR: {
    stage: "etapa não identificada",
    message: "Erro inesperado. Verificar detalhes técnicos no painel.",
    recommendedAction: "revisar no painel e reprocessar manualmente"
  }
};

export function normalizeDailyBatchError(code?: string | null): NormalizedDailyBatchError {
  const normalizedCode = code?.trim().toUpperCase() || "UNKNOWN_ERROR";
  const known = ERROR_CATALOG[normalizedCode] ?? ERROR_CATALOG.UNKNOWN_ERROR;
  return { code: normalizedCode, ...known };
}

export function renderDailyBatchSummary(
  input: DailyBatchSummaryInput,
  options: { includeSuccess: boolean; includeErrors: boolean; includeSkipped: boolean }
): DailyBatchSummaryRender {
  const successes = input.items.filter((item) => item.status === "SUCCESS");
  const skipped = input.items.filter((item) => item.status === "SKIPPED" || ["PENDING", "QUEUED", "PROCESSING"].includes(item.status));
  const errors = input.items.filter((item) => !["SUCCESS", "SKIPPED", "PENDING", "QUEUED", "PROCESSING"].includes(item.status));
  const lines = [
    input.homologation ? "Ambiente de homologação - teste de recebimento do resumo diário" : "Resumo operacional do lote diário",
    "",
    "Resumo:",
    `- Início: ${formatDateTime(input.startedAt ?? input.scheduledFor)}`,
    `- Fim: ${input.finishedAt ? formatDateTime(input.finishedAt) : "não finalizado"}`,
    `- Status do lote: ${input.status}`,
    `- Total de clientes: ${input.totalItems}`,
    `- Sucesso: ${input.successCount}`,
    `- Falhas: ${input.failedCount}`,
    `- Timeouts: ${input.timeoutCount}`,
    `- Revisão manual: ${input.manualReviewCount}`,
    `- Não consultados: ${input.skippedCount + input.pendingCount}`,
    "- Providers executados: Aparecida, Goiânia"
  ];

  if (options.includeSuccess) {
    lines.push("", "Sucessos:");
    lines.push(...renderItems(successes, (item) => [
      itemLabel(item),
      `  Status: ${item.status} | Débitos encontrados: ${item.debtsCount} | PDF emitido: ${item.pdfEmitted ? "sim" : "não"}`,
      `  consultationId: ${item.consultationId ?? "não disponível"}`
    ]));
  }

  if (options.includeErrors) {
    lines.push("", "Falhas / revisão manual:");
    lines.push(...renderItems(errors, (item) => {
      const error = normalizeDailyBatchError(item.errorCode);
      return [
        itemLabel(item),
        `  Status: ${item.status} | Etapa: ${error.stage} | Código: ${error.code}`,
        `  Motivo: ${error.message}`,
        `  Ação recomendada: ${error.recommendedAction}`,
        `  Revisão manual: ${item.manualReviewRequired ? "sim" : "não"}`,
        `  consultationId: ${item.consultationId ?? "não disponível"}`
      ];
    }));
  }

  if (options.includeSkipped) {
    lines.push("", "Não consultados:");
    lines.push(...renderItems(skipped, (item) => {
      const error = normalizeDailyBatchError(item.errorCode ?? (item.status === "SKIPPED" ? "ACTIVE_CONSULTATION_EXISTS" : "BATCH_INTERRUPTED"));
      return [itemLabel(item), `  Motivo: ${error.message}`];
    }));
  }

  return {
    subject: `Resumo diário de consultas municipais - ${formatDate(input.scheduledFor)}`,
    bodyText: lines.join("\n"),
    metadata: {
      successIncluded: options.includeSuccess ? successes.length : 0,
      errorsIncluded: options.includeErrors ? errors.length : 0,
      skippedIncluded: options.includeSkipped ? skipped.length : 0
    }
  };
}

export function parseSummaryEmailRecipients(value?: string | null) {
  return [...new Set((value ?? "").split(",").map((entry) => entry.trim().toLowerCase()).filter(isEmail))];
}

export function resolveDailyBatchSummaryRecipients(env: Record<string, string | undefined>) {
  const configuredTo = parseSummaryEmailRecipients(env.DAILY_BATCH_SUMMARY_EMAIL_TO);
  const configuredCc = parseSummaryEmailRecipients(env.DAILY_BATCH_SUMMARY_EMAIL_CC);
  const testMode = readBoolean(env.EMAIL_TEST_MODE, true);
  const allowRealRecipients = readBoolean(env.EMAIL_ALLOW_REAL_RECIPIENTS, false);

  if (!configuredTo.length) throw new Error("DAILY_BATCH_SUMMARY_EMAIL_TO_NOT_CONFIGURED");

  if (testMode) {
    const testRecipient = (env.EMAIL_TEST_RECIPIENT ?? configuredTo[0])?.trim().toLowerCase();
    if (!testRecipient || !isEmail(testRecipient)) throw new Error("EMAIL_TEST_RECIPIENT_NOT_CONFIGURED");
    if (!configuredTo.includes(testRecipient)) throw new Error("EMAIL_TEST_RECIPIENT_NOT_ALLOWED_FOR_DAILY_SUMMARY");
    return { to: [testRecipient], cc: [], testMode: true };
  }

  if (!allowRealRecipients) throw new Error("BLOCKED_REAL_RECIPIENTS_NOT_ALLOWED");
  return { to: configuredTo, cc: configuredCc, testMode: false };
}

export function readSummaryBoolean(env: Record<string, string | undefined>, key: string, fallback: boolean) {
  return readBoolean(env[key], fallback);
}

export async function deliverDailyBatchSummary(input: {
  subject: string;
  bodyText: string;
  to: string[];
  cc: string[];
  env: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
}): Promise<DailyBatchSummaryDeliveryResult> {
  const deliveryMode = (input.env.EMAIL_DELIVERY_MODE ?? "dry-run").trim().toLowerCase();
  if (deliveryMode !== "real") {
    return {
      status: "DRY_RUN",
      providerCalled: false,
      providerName: "dry-run",
      providerMessageId: null,
      providerHttpStatus: null,
      sentAt: null
    };
  }

  if (!readBoolean(input.env.EMAIL_REAL_SEND_ENABLED, false)) throw new Error("BLOCKED_REAL_SEND_NOT_ENABLED");
  const token = input.env.LOCAWEB_SMTP_TOKEN?.trim().replace(/^(?:"(.*)"|'(.*)')$/, "$1$2");
  if (!token) throw new Error("BLOCKED_MISSING_LOCAWEB_TOKEN");
  const from = input.env.EMAIL_FROM_ADDRESS?.trim();
  if (!from || !isEmail(from)) throw new Error("EMAIL_FROM_ADDRESS_NOT_CONFIGURED");

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Math.max(Number(input.env.LOCAWEB_SMTP_TIMEOUT_MS ?? "30000"), 1000));
  try {
    const response = await (input.fetchImpl ?? fetch)(
      `${input.env.LOCAWEB_SMTP_API_BASE_URL ?? "https://api.smtplw.com.br"}/v1/messages`,
      {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
          "x-auth-token": token
        },
        body: JSON.stringify({
          from,
          to: input.to,
          cc: input.cc,
          bcc: [],
          subject: input.subject,
          body: input.bodyText,
          headers: { "x-email-purpose": "daily-batch-summary" }
        }),
        signal: controller.signal
      }
    );
    if (response.status !== 201) throw new Error(`LOCAWEB_SUMMARY_SEND_FAILED_${response.status}`);
    const location = response.headers.get("location");
    return {
      status: "SENT",
      providerCalled: true,
      providerName: "locaweb",
      providerMessageId: location?.split("/").filter(Boolean).at(-1) ?? null,
      providerHttpStatus: response.status,
      sentAt: new Date()
    };
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw new Error("LOCAWEB_SUMMARY_TIMEOUT");
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

function renderItems(items: DailyBatchSummaryItem[], render: (item: DailyBatchSummaryItem) => string[]) {
  return items.length ? items.flatMap((item) => render(item)) : ["- Nenhum item."];
}

function itemLabel(item: DailyBatchSummaryItem) {
  return `- ${safeText(item.clientName)} | ${safeText(item.city ?? item.provider)} (${safeText(item.provider)}) | inscrição ${safeText(item.municipalRegistrationMasked)}`;
}

function safeText(value: string) {
  return value.replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);
}

function isEmail(value: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function readBoolean(value: string | undefined, fallback: boolean) {
  if (!value?.trim()) return fallback;
  return value.trim().toLowerCase() === "true";
}

function formatDate(value: Date) {
  return new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo" }).format(value);
}

function formatDateTime(value: Date) {
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    dateStyle: "short",
    timeStyle: "medium"
  }).format(value);
}
