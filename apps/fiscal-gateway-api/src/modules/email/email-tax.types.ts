export type TaxEmailDebtItem = {
  providerCode: "goiania" | "aparecida" | string;
  municipalityName: string;
  taxpayerName?: string;
  documentMasked?: string;
  registration?: string;
  debtType?: string;
  year?: number | string;
  reference?: string;
  installment?: string | number;
  dueDate?: string;
  amount: number;
  municipalIdentifier?: string;
  raw?: unknown;
};

export type TaxEmailAttachment = {
  filename: string;
  path: string;
  contentType: "application/pdf";
  providerCode: string;
  source: "existing-guide" | "generated-guide";
  downloadUrl?: string;
  downloadExpiresAt?: string;
};

export type TaxEmailPayload = {
  providerCode: string;
  municipalityName: string;
  taxpayerName?: string;
  documentMasked?: string;
  consultationId: string;
  generatedAt: string;
  debts: TaxEmailDebtItem[];
  totalAmount: number;
  attachments: TaxEmailAttachment[];
  attachmentDeliveryMode?: "attachment" | "secure-link" | "unavailable";
  attachmentDeliveryValidated?: boolean;
};

export type TaxAttachmentValidation = {
  providerCode: string;
  source: "existing-guide" | "generated-guide" | "consultation-evidence" | "storage-scan";
  path: string;
  filename: string;
  valid: boolean;
  reason:
    | "VALID_PDF"
    | "FILE_NOT_FOUND"
    | "EMPTY_FILE"
    | "INVALID_PDF_HEADER"
    | "NON_FINAL_GUIDE_PDF"
    | "MISSING_PDF"
    | "DUPLICATED_PATH"
    | "GENERATION_DISABLED"
    | "GENERATION_FAILED";
  consultationEvidenceId?: string;
  sizeBytes?: number;
  metadata?: Record<string, unknown>;
};
