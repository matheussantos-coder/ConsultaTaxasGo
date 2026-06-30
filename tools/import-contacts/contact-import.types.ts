export type ImportMode = "dry-run" | "commit";
export type ImportExecutionKind = "full-import" | "sync-metadata-only";

export type RawSpreadsheetRow = Record<string, unknown>;

export interface ImportContext {
  tenantId: string;
  workspaceId: string;
}

export interface ParsedProviderAccount {
  providerCode: "goiania" | "aparecida";
  providerIdentifier: string;
  identifierType: "inscricao_municipal" | "cpf_cnpj";
  city: "GOIANIA" | "APARECIDA DE GOIANIA";
  municipalRegistrationSource: string | null;
  metadata: Record<string, unknown>;
}

export interface ParsedImportRow {
  rowNumber: number;
  raw: RawSpreadsheetRow;
  name: string | null;
  legalName: string | null;
  email: string | null;
  phone: string | null;
  cpf: string | null;
  cnpj: string | null;
  city: string | null;
  normalizedCity: string;
  state: string | null;
  ibgeCode: string | null;
  isTargetCity: boolean;
  primaryDocument: string | null;
  primaryDocumentType: "CPF" | "CNPJ" | null;
  providerAccount: ParsedProviderAccount | null;
  metadata: Record<string, unknown>;
  sensitiveFlags: {
    hasCertificateUrl: boolean;
    hasCertificatePassword: boolean;
    hasCityHallPassword: boolean;
    hasSimpleAccessCode: boolean;
  };
  validationErrors: string[];
}

export interface CandidateAliasSet {
  cnpj?: string;
  cpf?: string;
  email?: string;
  namePhone?: string;
}

export interface ImportCandidate {
  key: string;
  rowNumbers: number[];
  aliases: CandidateAliasSet;
  name: string;
  legalName: string | null;
  email: string | null;
  phone: string | null;
  cpf: string | null;
  cnpj: string | null;
  primaryDocument: string | null;
  primaryDocumentType: "CPF" | "CNPJ" | null;
  state: string | null;
  metadata: Record<string, unknown>;
  providerAccounts: ParsedProviderAccount[];
  validationErrors: string[];
  sourceCities: Array<"GOIANIA" | "APARECIDA DE GOIANIA">;
}

export interface ExistingClientSnapshot {
  id: string;
  name: string;
  normalizedName: string;
  document: string;
  documentType: "CPF" | "CNPJ";
  status?: string;
  source?: string | null;
  importSource?: string | null;
  isTest?: boolean;
  processingBlocked?: boolean;
  processingBlockedReason?: string | null;
  phone: string | null;
  email: string | null;
  contacts: Array<{
    id: string;
    email: string;
    name: string | null;
    isPrimary: boolean;
    isBilling: boolean;
    isActive: boolean;
    receivesTaxEmails: boolean;
  }>;
  providerAccounts: Array<{
    id: string;
    providerCode: string;
    providerIdentifier: string;
    status: string;
  }>;
  metadata: Record<string, unknown>;
}

export interface ImportDecision {
  candidateKey: string;
  clientId: string | null;
  action: "create" | "update" | "skip" | "invalid";
  reasons: string[];
  rowNumbers: number[];
}

export interface ImportSummarySample {
  rowNumbers: number[];
  name: string;
  city: string;
  emailMasked: string | null;
  phoneMasked: string | null;
  cpfMasked: string | null;
  cnpjMasked: string | null;
  providerAccounts: Array<{
    providerCode: string;
    providerIdentifierMasked: string;
  }>;
}

export interface ImportSummary {
  executionKind: ImportExecutionKind;
  mode: ImportMode;
  filePath: string;
  tenantId: string;
  workspaceId: string;
  dbCheckEnabled: boolean;
  databaseReachable: boolean;
  databaseSource: "none" | "internal-api";
  startedAt: string;
  finishedAt: string;
  totalRowsRead: number;
  ignoredByCity: number;
  eligibleTotal: number;
  eligibleGoiania: number;
  eligibleAparecida: number;
  invalidTotal: number;
  duplicateRowsDetected: number;
  duplicateRowsInFile: number;
  duplicateRowsInDatabase: number;
  createdTotal: number;
  updatedTotal: number;
  skippedTotal: number;
  wouldCreateTotal: number;
  wouldUpdateTotal: number;
  wouldSkipTotal: number;
  commitExecuted: boolean;
  rejectedRows: Array<{
    rowNumber: number;
    reasons: string[];
    city: string | null;
    name: string | null;
  }>;
  decisions: ImportDecision[];
  samples: ImportSummarySample[];
  warnings: string[];
  metadataSync?: {
    totalMatched: number;
    totalWouldUpdate: number;
    totalWouldSkip: number;
    totalNotFound: number;
    fields: string[];
    sample: Array<{
      clientId: string;
      name: string;
      city: string;
      emailMasked: string | null;
      changedFields: string[];
    }>;
  };
}
