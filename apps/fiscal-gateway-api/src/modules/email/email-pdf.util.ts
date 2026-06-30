import { closeSync, existsSync, openSync, readSync, statSync } from "fs";

export function isValidPdf(filePath: string): boolean {
  return validatePdfFile(filePath).valid;
}

type PdfValidationOptions = {
  providerCode?: string;
  metadata?: Record<string, unknown> | null;
};

export function validatePdfFile(filePath: string, options: PdfValidationOptions = {}) {
  if (!existsSync(filePath)) {
    return { valid: false, reason: "FILE_NOT_FOUND" as const, sizeBytes: 0 };
  }

  const stats = statSync(filePath);
  if (!stats.isFile() || stats.size <= 0) {
    return { valid: false, reason: "EMPTY_FILE" as const, sizeBytes: Number(stats.size || 0) };
  }

  const handle = openSync(filePath, "r");
  try {
    const headerBuffer = Buffer.alloc(32);
    const bytesRead = readSync(handle, headerBuffer, 0, headerBuffer.length, 0);
    const header = headerBuffer.subarray(0, bytesRead).toString("utf8").replace(/^\uFEFF/, "").trimStart();
    if (!header.startsWith("%PDF")) {
      return { valid: false, reason: "INVALID_PDF_HEADER" as const, sizeBytes: stats.size };
    }

    const semanticValidation = validatePdfSemantics(filePath, options.providerCode, options.metadata);
    if (!semanticValidation.valid) {
      return { valid: false, reason: semanticValidation.reason, sizeBytes: stats.size };
    }

    return { valid: true, reason: "VALID_PDF" as const, sizeBytes: stats.size };
  } finally {
    closeSync(handle);
  }
}

function validatePdfSemantics(
  filePath: string,
  providerCode?: string,
  metadata?: Record<string, unknown> | null
) {
  if (providerCode !== "goiania") {
    return { valid: true as const };
  }

  return validateGoianiaPdfSemantics(filePath, metadata);
}

function validateGoianiaPdfSemantics(filePath: string, metadata?: Record<string, unknown> | null) {
  const normalizedMetadata = asRecord(metadata);
  const evidenceType = String(normalizedMetadata.evidenceType ?? "").trim();
  const source = String(normalizedMetadata.source ?? "").trim().toLowerCase();
  const finalUrl = String(normalizedMetadata.finalUrl ?? "").trim();
  const selectedChecked = extractNestedBoolean(normalizedMetadata, ["selectedDebt", "checked"]);
  const looksLikeDebtListUrl = /ListaDebitos/i.test(finalUrl);
  const hasGuideKeyInUrl = extractGoianiaGuideKey(finalUrl) !== null;
  const textPreview = readPdfTextPreview(filePath);
  const looksLikeIntermediateText = /(ListaDebitos|Selecione|Selecionado|OutSystems|PortalTributos)/i.test(textPreview);

  if (evidenceType === "PDF_PREVIEW") {
    return { valid: false as const, reason: "NON_FINAL_GUIDE_PDF" as const };
  }

  if (looksLikeDebtListUrl || looksLikeIntermediateText) {
    return { valid: false as const, reason: "NON_FINAL_GUIDE_PDF" as const };
  }

  if (source === "html-to-pdf") {
    if (selectedChecked !== true) {
      return { valid: false as const, reason: "NON_FINAL_GUIDE_PDF" as const };
    }

    if (!hasGuideKeyInUrl) {
      return { valid: false as const, reason: "NON_FINAL_GUIDE_PDF" as const };
    }
  }

  return { valid: true as const };
}

function readPdfTextPreview(filePath: string) {
  const stats = statSync(filePath);
  const previewSize = Math.min(stats.size, 65536);
  const handle = openSync(filePath, "r");
  try {
    const buffer = Buffer.alloc(previewSize);
    const bytesRead = readSync(handle, buffer, 0, previewSize, 0);
    return buffer
      .subarray(0, bytesRead)
      .toString("latin1")
      .replace(/[^\x20-\x7E]+/g, " ");
  } finally {
    closeSync(handle);
  }
}

function extractGoianiaGuideKey(url: string) {
  try {
    const value = new URL(url).searchParams.get("chave")?.trim();
    return value || null;
  } catch {
    return null;
  }
}

function extractNestedBoolean(record: Record<string, unknown>, path: string[]) {
  let current: unknown = record;
  for (const key of path) {
    if (!current || typeof current !== "object" || Array.isArray(current)) {
      return null;
    }
    current = (current as Record<string, unknown>)[key];
  }

  if (typeof current === "boolean") {
    return current;
  }

  if (typeof current === "string") {
    const value = current.trim().toLowerCase();
    if (value === "true") {
      return true;
    }
    if (value === "false") {
      return false;
    }
  }

  return null;
}

function asRecord(value: unknown) {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
