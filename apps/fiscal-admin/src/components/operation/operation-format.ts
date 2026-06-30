export type OperationalTone = "primary" | "success" | "warning" | "danger" | "muted";

export type HumanReadableOutcome = {
  title: string;
  description: string;
  actionLabel: string;
  severity: OperationalTone;
};

type HumanReadableOutcomeInput = {
  status?: string | null;
  operationalOutcome?: string | null;
  errorCode?: string | null;
  errorMessage?: string | null;
  reviewReason?: string | null;
  providerCode?: string | null;
  hasDebts?: boolean;
};

const TECHNICAL_MESSAGE_PATTERNS = [
  "BROWSERCONTEXT.WAITFOREVENT",
  "NET::ERR_NAME_NOT_RESOLVED",
  "ERR_NAME_NOT_RESOLVED",
  "HTTP_503",
  "TIMEOUT",
  "PLAYWRIGHT",
  "BOOTSTRAP",
  "STALE_NON_TERMINAL"
];

export function maskDocument(document: string, documentType?: string | null) {
  const digits = document.replace(/\D/g, "");

  if (documentType === "CNPJ" || digits.length === 14) {
    if (digits.length === 14) {
      return `${digits.slice(0, 2)}.***.***/****-${digits.slice(-2)}`;
    }
  }

  if (documentType === "CPF" || digits.length === 11) {
    if (digits.length === 11) {
      return `${digits.slice(0, 3)}.***.***-${digits.slice(-2)}`;
    }
  }

  if (digits.length >= 4) {
    return `${digits.slice(0, Math.min(3, digits.length - 2))}${"*".repeat(Math.max(digits.length - 5, 3))}${digits.slice(-2)}`;
  }

  return document ? "***" : "-";
}

export function maskEmail(value: unknown): string {
  if (Array.isArray(value)) {
    return value.map((entry) => maskEmail(entry)).join(", ");
  }

  if (typeof value !== "string" || !value.includes("@")) {
    return "-";
  }

  const [localPart, domain] = value.split("@");
  if (!localPart || !domain) {
    return "-";
  }

  const visible = localPart.slice(0, Math.min(2, localPart.length));
  const maskedLength = Math.max(localPart.length - visible.length, 2);
  return `${visible}${"*".repeat(maskedLength)}@${domain}`;
}

export function formatDateTime(value: string) {
  return new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" }).format(new Date(value));
}

export function formatDate(value: string) {
  return new Intl.DateTimeFormat("pt-BR", { dateStyle: "short" }).format(new Date(value));
}

export function formatCurrency(value: number | string | null | undefined) {
  return new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency: "BRL"
  }).format(Number(value ?? 0));
}

export function formatProviderLabel(providerCode?: string | null) {
  if (!providerCode) {
    return "-";
  }

  const code = providerCode.toLowerCase();
  if (code === "goiania") {
    return "Goiânia";
  }
  if (code === "aparecida_de_goiania" || code === "aparecida") {
    return "Aparecida";
  }

  return providerCode;
}

export function formatStatusLabel(status?: string | null) {
  if (!status) {
    return "-";
  }

  const labels: Record<string, string> = {
    ACTIVE: "Ativo",
    INACTIVE: "Inativo",
    SUCCESS: "Sucesso",
    PARTIAL_SUCCESS: "Sucesso parcial",
    FAILED: "Falhou",
    TIMEOUT: "Demorou demais",
    BLOCKED: "Bloqueado",
    COMPLETED_WITH_FAILURES: "Concluído com falhas",
    SKIPPED_ALREADY_RUNNING: "Já estava em andamento",
    SKIPPED_ALREADY_COMPLETED: "Já foi concluído hoje",
    PENDING: "Pendente",
    PROCESSING: "Em andamento",
    COMPLETED: "Concluído",
    QUEUED: "Na fila",
    ACCEPTED: "Recebido",
    SENT: "Enviado",
    ERROR: "Erro",
    RETRYING: "Tentando novamente",
    MANUAL_REVIEW: "Revisão manual",
    PROVIDER_UNAVAILABLE: "Prefeitura fora do ar",
    RETRY_LATER: "Tentar novamente depois"
  };

  return labels[status] ?? status;
}

export function statusTone(status?: string | null) {
  if (!status) {
    return "muted" as const;
  }

  const upper = status.toUpperCase();
  if (["ACTIVE", "SUCCESS", "PARTIAL_SUCCESS", "COMPLETED", "SENT"].includes(upper)) {
    return "success" as const;
  }
  if (["FAILED", "BLOCKED", "ERROR", "PROVIDER_UNAVAILABLE"].includes(upper)) {
    return "danger" as const;
  }
  if (["PENDING", "PROCESSING", "QUEUED", "ACCEPTED", "RETRYING", "TIMEOUT", "MANUAL_REVIEW", "RETRY_LATER"].includes(upper)) {
    return "warning" as const;
  }

  return "muted" as const;
}

function isTechnicalText(value?: string | null) {
  if (!value) {
    return false;
  }

  return /[A-Z0-9_]{8,}/.test(value) || TECHNICAL_MESSAGE_PATTERNS.some((pattern) => value.toUpperCase().includes(pattern));
}

function describeKnownErrorCode(errorCode?: string | null, providerCode?: string | null): HumanReadableOutcome | null {
  if (!errorCode) {
    return null;
  }

  const code = errorCode.toUpperCase();
  const providerLabel = formatProviderLabel(providerCode);

  const known: Record<string, HumanReadableOutcome> = {
    GOIANIA_PROVIDER_WINDOW_BUSY: {
      title: "Tentar novamente depois",
      description: "A consulta precisa ser tentada novamente.",
      actionLabel: "Tentar depois",
      severity: "warning"
    },
    APARECIDA_BOOTSTRAP_HTTP_503: {
      title: "Prefeitura fora do ar",
      description: "O portal estava fora do ar.",
      actionLabel: "Tentar depois",
      severity: "danger"
    },
    PROVIDER_UNAVAILABLE: {
      title: "Prefeitura fora do ar",
      description: `O portal${providerLabel !== "-" ? ` de ${providerLabel}` : ""} estava fora do ar.`,
      actionLabel: "Tentar depois",
      severity: "danger"
    },
    GOIANIA_STALE_NON_TERMINAL: {
      title: "Tentar novamente depois",
      description: "A consulta precisa ser tentada novamente.",
      actionLabel: "Tentar depois",
      severity: "warning"
    }
  };

  return known[code] ?? null;
}

function describeKnownErrorMessage(errorMessage?: string | null, providerCode?: string | null): HumanReadableOutcome | null {
  if (!errorMessage) {
    return null;
  }

  const normalized = errorMessage.toUpperCase();

  if (normalized.includes("BROWSERCONTEXT.WAITFOREVENT") || normalized.includes("TIMEOUT")) {
    return {
      title: "Demorou demais",
      description: "A prefeitura demorou demais para responder.",
      actionLabel: "Ver detalhes",
      severity: "warning"
    };
  }

  if (normalized.includes("HTTP_503") || normalized.includes("ERR_NAME_NOT_RESOLVED")) {
    return {
      title: "Prefeitura fora do ar",
      description: `O portal${providerCode ? ` de ${formatProviderLabel(providerCode)}` : ""} estava fora do ar.`,
      actionLabel: "Tentar depois",
      severity: "danger"
    };
  }

  return null;
}

function sanitizeOperationalReason(value?: string | null) {
  if (!value) {
    return null;
  }

  if (isTechnicalText(value)) {
    return null;
  }

  return value;
}

export function formatOperationalStatus(status?: string | null, errorCode?: string | null) {
  return getHumanReadableOutcome({ status, errorCode });
}

export function getHumanReadableOutcome(input: HumanReadableOutcomeInput): HumanReadableOutcome {
  const knownByCode = describeKnownErrorCode(input.errorCode, input.providerCode);
  if (knownByCode) {
    return knownByCode;
  }

  const knownByMessage = describeKnownErrorMessage(input.errorMessage ?? input.reviewReason, input.providerCode);
  if (knownByMessage) {
    return knownByMessage;
  }

  const humanReason = sanitizeOperationalReason(input.reviewReason) ?? sanitizeOperationalReason(input.errorMessage);

  switch (input.operationalOutcome) {
    case "SUCCESS":
      return {
        title: "Sucesso",
        description: input.hasDebts
          ? "A consulta foi concluída e trouxe resultado para análise."
          : "A consulta foi concluída sem pendências para este cliente.",
        actionLabel: "Ver detalhes",
        severity: "success"
      };
    case "MANUAL_REVIEW":
      return {
        title: "Revisão manual",
        description: humanReason ?? "A consulta precisa ser verificada antes de seguir.",
        actionLabel: "Ver revisão",
        severity: "warning"
      };
    case "BLOCKED":
      return {
        title: "Bloqueado",
        description: humanReason ?? "Cliente bloqueado por regra operacional.",
        actionLabel: "Ver bloqueio",
        severity: "muted"
      };
    case "PROVIDER_UNAVAILABLE":
      return {
        title: "Prefeitura fora do ar",
        description: "O portal estava fora do ar.",
        actionLabel: "Tentar depois",
        severity: "danger"
      };
    case "RETRY_LATER":
      return {
        title: "Tentar novamente depois",
        description: humanReason ?? "A consulta precisa ser tentada novamente.",
        actionLabel: "Tentar depois",
        severity: "warning"
      };
    case "PENDING":
      return {
        title: "Pendente",
        description: "A consulta ainda não terminou.",
        actionLabel: "Acompanhar",
        severity: "warning"
      };
  }

  switch (input.status) {
    case "SUCCESS":
    case "PARTIAL_SUCCESS":
      return {
        title: "Sucesso",
        description: input.hasDebts
          ? "A consulta terminou com sucesso e trouxe um resultado para análise."
          : "A consulta terminou com sucesso.",
        actionLabel: "Ver detalhes",
        severity: "success"
      };
    case "FAILED":
      return {
        title: "Erro técnico",
        description: humanReason ?? "Erro técnico. Ver detalhes.",
        actionLabel: "Ver detalhes",
        severity: "danger"
      };
    case "TIMEOUT":
      return {
        title: "Demorou demais",
        description: "A prefeitura demorou demais para responder.",
        actionLabel: "Tentar depois",
        severity: "warning"
      };
    case "QUEUED":
      return {
        title: "Na fila",
        description: "A consulta está aguardando processamento.",
        actionLabel: "Acompanhar",
        severity: "warning"
      };
    case "PROCESSING":
      return {
        title: "Em andamento",
        description: "A consulta está sendo processada agora.",
        actionLabel: "Acompanhar",
        severity: "primary"
      };
    case "RETRYING":
      return {
        title: "Tentando novamente",
        description: "O sistema está fazendo uma nova tentativa automática.",
        actionLabel: "Acompanhar",
        severity: "warning"
      };
    case "BLOCKED":
      return {
        title: "Bloqueado",
        description: humanReason ?? "Cliente bloqueado por regra operacional.",
        actionLabel: "Ver bloqueio",
        severity: "muted"
      };
  }

  return {
    title: formatStatusLabel(input.status ?? input.operationalOutcome),
    description: humanReason ?? "Erro técnico. Ver detalhes.",
    actionLabel: "Ver detalhes",
    severity: statusTone(input.status ?? input.operationalOutcome)
  };
}

export function getProviderDeliveryStage(metadata: Record<string, unknown> | null | undefined) {
  if (!metadata || typeof metadata !== "object") {
    return null;
  }

  const direct = metadata.providerDeliveryStage;
  if (typeof direct === "string" && direct.trim()) {
    return direct;
  }

  const lastStatusPoll = metadata.lastStatusPoll;
  if (!lastStatusPoll || typeof lastStatusPoll !== "object") {
    return null;
  }

  const pollStage = (lastStatusPoll as Record<string, unknown>).providerDeliveryStage;
  return typeof pollStage === "string" && pollStage.trim() ? pollStage : null;
}

export function formatProviderDeliveryStageLabel(stage?: string | null, inboxConfirmed?: boolean) {
  if (inboxConfirmed) {
    return "Recebimento confirmado";
  }

  const labels: Record<string, string> = {
    PROVIDER_ACCEPTED: "Recebido pelo provedor",
    PROVIDER_QUEUED: "Na fila do provedor",
    PROVIDER_SENT: "Enviado pelo provedor",
    PROVIDER_DELIVERED: "Entregue",
    PROVIDER_BOUNCED: "Falhou",
    PROVIDER_REJECTED: "Rejeitado",
    PROVIDER_DROPPED: "Falhou",
    PROVIDER_STATUS_UNKNOWN: "Situação do provedor desconhecida"
  };

  return labels[stage ?? ""] ?? "Situação do provedor indisponível";
}

export function providerDeliveryTone(stage?: string | null, inboxConfirmed?: boolean) {
  if (inboxConfirmed) {
    return "success" as const;
  }

  if (stage === "PROVIDER_SENT" || stage === "PROVIDER_DELIVERED") {
    return "success" as const;
  }

  if (stage === "PROVIDER_ACCEPTED" || stage === "PROVIDER_QUEUED") {
    return "warning" as const;
  }

  if (stage === "PROVIDER_BOUNCED" || stage === "PROVIDER_REJECTED" || stage === "PROVIDER_DROPPED") {
    return "danger" as const;
  }

  return "muted" as const;
}

export function describeProviderDelivery(metadata: Record<string, unknown> | null | undefined, fallbackStatus?: string | null) {
  const stage = getProviderDeliveryStage(metadata);
  const inboxConfirmed = metadata?.inboxConfirmed === true;
  const operationalReady = metadata?.operationalDeliveryReady === true;
  const label = formatProviderDeliveryStageLabel(stage, inboxConfirmed);

  if (inboxConfirmed) {
    return {
      label,
      detail: "A confirmação manual de recebimento já foi registrada.",
      tone: providerDeliveryTone(stage, inboxConfirmed),
      operationalReady
    };
  }

  if (stage === "PROVIDER_QUEUED") {
    return {
      label,
      detail: "O provedor recebeu a mensagem, mas ainda não concluiu o envio.",
      tone: providerDeliveryTone(stage, inboxConfirmed),
      operationalReady
    };
  }

  if (stage === "PROVIDER_ACCEPTED") {
    return {
      label,
      detail: "A mensagem foi aceita pelo provedor, mas ainda não há confirmação de envio.",
      tone: providerDeliveryTone(stage, inboxConfirmed),
      operationalReady
    };
  }

  if (stage === "PROVIDER_SENT") {
    return {
      label,
      detail: "O provedor informa que enviou a mensagem. O operador ainda pode confirmar o recebimento.",
      tone: providerDeliveryTone(stage, inboxConfirmed),
      operationalReady
    };
  }

  if (stage === "PROVIDER_DELIVERED") {
    return {
      label,
      detail: "O provedor informa entrega concluída.",
      tone: providerDeliveryTone(stage, inboxConfirmed),
      operationalReady
    };
  }

  if (stage === "PROVIDER_BOUNCED" || stage === "PROVIDER_REJECTED" || stage === "PROVIDER_DROPPED") {
    return {
      label,
      detail: "O provedor registrou falha ou rejeição no envio.",
      tone: providerDeliveryTone(stage, inboxConfirmed),
      operationalReady
    };
  }

  return {
    label: formatStatusLabel(fallbackStatus),
    detail: "Não há rastreio suficiente para concluir o envio.",
    tone: statusTone(fallbackStatus),
    operationalReady
  };
}
