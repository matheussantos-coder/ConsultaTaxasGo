import { normalizeDocument, maskDocument } from "../../apps/fiscal-gateway-api/src/modules/clients/client-validation.util";

export function normalizeWhitespace(value: unknown): string {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

export function digitsOnly(value: unknown): string {
  return String(value ?? "").replace(/\D/g, "");
}

export function normalizeEmail(value: unknown): string {
  return normalizeWhitespace(value).toLowerCase();
}

export function normalizePersonName(value: unknown): string {
  return normalizeWhitespace(value)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase();
}

export function normalizeNamePhoneKey(name: unknown, phone: unknown): string | null {
  const normalizedName = normalizePersonName(name);
  const normalizedPhone = digitsOnly(phone);
  if (!normalizedName || !normalizedPhone) {
    return null;
  }
  return `${normalizedName}::${normalizedPhone}`;
}

export function parseBooleanLike(value: unknown): boolean | null {
  const normalized = normalizeWhitespace(value).toUpperCase();
  if (!normalized) {
    return null;
  }
  if (["SIM", "S", "TRUE", "ATIVA", "ATIVO", "YES"].includes(normalized)) {
    return true;
  }
  if (["NAO", "N", "FALSE", "INATIVA", "INATIVO", "SUSPENSA", "SUSPENSO", "NO"].includes(normalized)) {
    return false;
  }
  return null;
}

export function parseExcelDate(value: unknown): string | null {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString();
  }

  const trimmed = normalizeWhitespace(value);
  if (!trimmed) {
    return null;
  }

  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    return null;
  }

  return parsed.toISOString();
}

export function safeString(value: unknown): string | null {
  const normalized = normalizeWhitespace(value);
  return normalized || null;
}

export function maskEmail(value: string | null): string | null {
  if (!value) {
    return null;
  }
  const [local, domain] = value.split("@");
  if (!local || !domain) {
    return "***";
  }
  return `${local.slice(0, Math.min(2, local.length))}***@${domain}`;
}

export function maskPhone(value: string | null): string | null {
  if (!value) {
    return null;
  }
  if (value.length <= 4) {
    return `${value.slice(0, 1)}***`;
  }
  return `${value.slice(0, 2)}***${value.slice(-2)}`;
}

export function maskIdentifier(value: string | null): string | null {
  if (!value) {
    return null;
  }
  const digits = digitsOnly(value);
  if (!digits) {
    return "***";
  }
  if (digits.length === 11 || digits.length === 14) {
    return maskDocument(digits);
  }
  if (digits.length <= 4) {
    return `${digits.slice(0, 1)}***`;
  }
  return `${digits.slice(0, 2)}***${digits.slice(-2)}`;
}

export function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  return value as Record<string, unknown>;
}

export function normalizeStoredDocument(value: string | null): string | null {
  if (!value) {
    return null;
  }
  const normalized = normalizeDocument(value);
  return normalized || null;
}
