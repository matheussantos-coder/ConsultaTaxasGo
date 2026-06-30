import { ConsultationStatus } from "@prisma/client";

export type OperationalOutcome =
  | "SUCCESS"
  | "MANUAL_REVIEW"
  | "BLOCKED"
  | "PROVIDER_UNAVAILABLE"
  | "RETRY_LATER"
  | "PENDING";

type ClassificationInput = {
  status: ConsultationStatus;
  hasDebts: boolean;
  hasPdf: boolean;
  sent: boolean;
  simulatedDispatch: boolean;
  errorCode?: string | null;
  errorMessage?: string | null;
  metadata?: Record<string, unknown> | null;
};

const PROVIDER_UNAVAILABLE_CODES = new Set([
  "APARECIDA_BOOTSTRAP_HTTP_503",
  "GOIANIA_PROVIDER_DNS_FAILURE",
  "GOIANIA_PROVIDER_NETWORK_UNAVAILABLE",
  "PORTAL_UNAVAILABLE",
  "DNS_UNAVAILABLE",
  "CIRCUIT_BREAKER_OPEN"
]);

const RETRY_LATER_CODES = new Set([
  "GOIANIA_PROVIDER_WINDOW_BUSY",
  "PROVIDER_WINDOW_BUSY",
  "WINDOW_BUSY",
  "RATE_LIMIT",
  "RATE_LIMITED"
]);

const BLOCKED_CODES = new Set([
  "ALREADY_SENT_TODAY",
  "DUPLICATE",
  "DUPLICATED",
  "INVALID_REGISTRATION",
  "INVALID_DOCUMENT",
  "PROCESSING_BLOCKED",
  "MUNICIPAL_BLOCK"
]);

export function classifyOperationalOutcome(input: ClassificationInput): OperationalOutcome {
  if (isPendingStatus(input.status)) {
    return "PENDING";
  }

  if (isProviderUnavailable(input)) {
    return "PROVIDER_UNAVAILABLE";
  }

  if (isRetryLater(input)) {
    return "RETRY_LATER";
  }

  if (isBlocked(input)) {
    return "BLOCKED";
  }

  if (isSuccess(input)) {
    return "SUCCESS";
  }

  return "MANUAL_REVIEW";
}

export function deriveReviewReason(input: ClassificationInput, outcome: OperationalOutcome): string | null {
  const errorCode = normalizeText(input.errorCode);
  const errorMessage = String(input.errorMessage ?? "").trim();

  if (outcome === "SUCCESS") {
    return input.hasDebts
      ? input.hasPdf || input.sent || input.simulatedDispatch
        ? "Fluxo automatico concluido"
        : "Consulta concluida sem artefato final"
      : "Consulta concluida sem debitos";
  }

  if (outcome === "PENDING") {
    return "Consulta ainda em processamento";
  }

  if (outcome === "PROVIDER_UNAVAILABLE") {
    return errorCode || errorMessage || "Provider indisponivel";
  }

  if (outcome === "RETRY_LATER") {
    return errorCode || errorMessage || "Erro transitorio controlado";
  }

  if (outcome === "BLOCKED") {
    return errorCode || errorMessage || "Cliente bloqueado por regra operacional";
  }

  if (errorCode) {
    return errorCode;
  }

  if (errorMessage) {
    return errorMessage;
  }

  if (input.status === ConsultationStatus.TIMEOUT) {
    return "Timeout operacional";
  }

  if (input.status === ConsultationStatus.WAITING_FOR_MANUAL_CAPTCHA) {
    return "Captcha pendente de resolucao manual";
  }

  return "Revisao manual necessaria";
}

export function needsManualReview(outcome: OperationalOutcome) {
  return outcome === "MANUAL_REVIEW" || outcome === "PROVIDER_UNAVAILABLE";
}

function isPendingStatus(status: ConsultationStatus) {
  return status === ConsultationStatus.QUEUED
    || status === ConsultationStatus.PROCESSING
    || status === ConsultationStatus.RETRYING
    || status === ConsultationStatus.WAITING_FOR_MANUAL_CAPTCHA;
}

function isSuccess(input: ClassificationInput) {
  if (input.status !== ConsultationStatus.SUCCESS && input.status !== ConsultationStatus.PARTIAL_SUCCESS) {
    return false;
  }

  if (!input.hasDebts) {
    return true;
  }

  return input.hasPdf || input.sent || input.simulatedDispatch;
}

function isBlocked(input: ClassificationInput) {
  if (input.status === ConsultationStatus.BLOCKED) {
    return true;
  }

  const normalized = collectSearchTerms(input);
  return [...BLOCKED_CODES].some((code) => normalized.includes(code))
    || normalized.includes("DUPLICATE")
    || normalized.includes("DUPLICIDADE")
    || normalized.includes("ALREADY_SENT_TODAY")
    || normalized.includes("INSCRICAO INVALIDA")
    || normalized.includes("DOCUMENTO INVALIDO")
    || normalized.includes("CLIENTE BLOQUEADO");
}

function isProviderUnavailable(input: ClassificationInput) {
  if (input.metadata?.providerUnavailable === true) {
    return true;
  }

  const normalizedCode = normalizeText(input.errorCode);
  if (normalizedCode && PROVIDER_UNAVAILABLE_CODES.has(normalizedCode)) {
    return true;
  }

  const normalized = collectSearchTerms(input);
  return normalized.includes("HTTP 503")
    || normalized.includes("BOOTSTRAP_HTTP_503")
    || normalized.includes("PROVIDER DNS")
    || normalized.includes(" DNS ")
    || normalized.includes("PORTAL INDISPON")
    || normalized.includes("PORTAL_UNAVAILABLE")
    || normalized.includes("NETWORK UNAVAILABLE")
    || normalized.includes("ERR_NAME_NOT_RESOLVED")
    || normalized.includes("CIRCUIT BREAKER");
}

function isRetryLater(input: ClassificationInput) {
  const normalizedCode = normalizeText(input.errorCode);
  if (normalizedCode && RETRY_LATER_CODES.has(normalizedCode)) {
    return true;
  }

  const normalized = collectSearchTerms(input);
  return normalized.includes("PROVIDER_WINDOW_BUSY")
    || normalized.includes("WINDOW BUSY")
    || normalized.includes("JANELA EXCLUSIVA")
    || normalized.includes("EXCLUSIVE WINDOW")
    || normalized.includes("RATE LIMIT")
    || normalized.includes("RATE_LIMIT");
}

function collectSearchTerms(input: ClassificationInput) {
  return ` ${
    [
    normalizeText(input.errorCode),
    normalizeText(input.errorMessage),
    normalizeText(input.metadata?.providerWindowBusyReason),
    normalizeText(input.metadata?.processingBlockedReason)
  ]
    .filter(Boolean)
    .join(" ")
  } `;
}

function normalizeText(value: unknown) {
  return String(value ?? "").trim().toUpperCase();
}
