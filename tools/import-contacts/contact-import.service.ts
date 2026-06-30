import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseContactImportRow } from "./contact-row.parser";
import { collectCandidateValidationErrors, collectRowValidationErrors } from "./contact-import.validator";
import type {
  ExistingClientSnapshot,
  ImportCandidate,
  ImportContext,
  ImportDecision,
  ImportExecutionKind,
  ImportMode,
  ImportSummary,
  ImportSummarySample,
  ParsedImportRow,
  RawSpreadsheetRow
} from "./contact-import.types";
import {
  asRecord,
  maskEmail,
  maskIdentifier,
  maskPhone,
  normalizeEmail,
  normalizeNamePhoneKey,
  normalizePersonName,
  normalizeStoredDocument
} from "./contact-import.utils";

const DEFAULT_TENANT_ID = (process.env.ADMIN_AUTH_TENANT_ID ?? "11111111-1111-1111-1111-111111111111").trim();
const DEFAULT_WORKSPACE_ID = (process.env.ADMIN_AUTH_WORKSPACE_ID ?? "22222222-2222-2222-2222-222222222222").trim();
const DEFAULT_API_BASE_URL = (process.env.API_BASE_URL ?? process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001").trim();
const SHEET_NAME = "ABA 1";
const REQUIRED_COLUMNS = ["cidade"];
const IMPORT_SOURCE = "Dados_para_Apuracao_20260615";
const IMPORT_BATCH = "goiania_aparecida_20260615";
const IMPORTED_FROM = "FASE_IMPORTACAO_CONTATOS_GOIANIA_APARECIDA";
const METADATA_SYNC_FIELDS = ["source", "importSource", "metadata.importBatch", "metadata.importedFrom", "metadata.lastImportSyncAt"];

export async function runContactImport(options: {
  filePath: string;
  mode: ImportMode;
  dbCheck?: boolean;
  tenantId?: string;
  workspaceId?: string;
  executionKind?: ImportExecutionKind;
}) {
  ensureEnvLoaded();

  const startedAt = new Date();
  const context: ImportContext = {
    tenantId: options.tenantId?.trim() || DEFAULT_TENANT_ID,
    workspaceId: options.workspaceId?.trim() || DEFAULT_WORKSPACE_ID
  };
  const executionKind = options.executionKind ?? "full-import";
  const dbCheckEnabled = options.mode === "commit" ? true : options.dbCheck === true;

  const workbook = readWorkbookRows(options.filePath);
  ensureRequiredColumns(workbook.headers);

  const parsedRows = workbook.rows.map((row) => parseContactImportRow(row.rowNumber, row.values));
  return executeImport({
    filePath: path.resolve(process.cwd(), options.filePath),
    executionKind,
    mode: options.mode,
    dbCheckEnabled,
    context,
    parsedRows,
    startedAt
  });
}

function readWorkbookRows(filePath: string): {
  headers: string[];
  rows: Array<{ rowNumber: number; values: RawSpreadsheetRow }>;
} {
  const absolutePath = path.resolve(process.cwd(), filePath);
  if (!existsSync(absolutePath)) {
    throw new Error(`PLANILHA_NAO_ENCONTRADA: ${absolutePath}`);
  }

  const scriptPath = path.resolve(process.cwd(), "tools", "import-contacts", "read_excel_sheet.py");
  const result = spawnSync("python", [scriptPath, absolutePath, SHEET_NAME], {
    cwd: process.cwd(),
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
    env: {
      ...process.env,
      PYTHONIOENCODING: "utf-8"
    }
  });

  if (result.status !== 0) {
    throw new Error(`FALHA_LEITURA_XLSX: ${result.stdout || result.stderr}`.trim());
  }

  const payload = JSON.parse(result.stdout) as {
    headers: string[];
    rows: Array<{ rowNumber: number; values: RawSpreadsheetRow }>;
  };

  return payload;
}

function ensureRequiredColumns(headers: string[]) {
  for (const column of REQUIRED_COLUMNS) {
    if (!headers.includes(column)) {
      throw new Error(`COLUNA_OBRIGATORIA_AUSENTE: ${column}`);
    }
  }
}

function ensureEnvLoaded() {
  const envPath = path.resolve(process.cwd(), ".env");
  if (!existsSync(envPath)) {
    return;
  }

  const content = readFileSync(envPath, "utf8");
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }
    const separatorIndex = line.indexOf("=");
    if (separatorIndex <= 0) {
      continue;
    }
    const key = line.slice(0, separatorIndex).trim();
    const value = line.slice(separatorIndex + 1).trim().replace(/^['"]|['"]$/g, "");
    if (!process.env[key]) {
      process.env[key] = value;
    }
  }

  if (process.env.INTERNAL_API_BASE_URL) {
    process.env.INTERNAL_API_BASE_URL = normalizeApiBaseUrl(process.env.INTERNAL_API_BASE_URL);
  }
  if (process.env.API_BASE_URL) {
    process.env.API_BASE_URL = normalizeApiBaseUrl(process.env.API_BASE_URL);
  }
  if (process.env.NEXT_PUBLIC_API_URL) {
    process.env.NEXT_PUBLIC_API_URL = normalizeApiBaseUrl(process.env.NEXT_PUBLIC_API_URL);
  }
}

function normalizeApiBaseUrl(value: string) {
  if (existsSync("/.dockerenv")) {
    return value.replace(/\/$/, "");
  }

  return value
    .replace("http://api:", "http://localhost:")
    .replace("http://127.0.0.1:", "http://localhost:")
    .replace(/\/$/, "");
}

async function executeImport(input: {
  filePath: string;
  executionKind: ImportExecutionKind;
  mode: ImportMode;
  dbCheckEnabled: boolean;
  context: ImportContext;
  parsedRows: ParsedImportRow[];
  startedAt: Date;
}): Promise<ImportSummary> {
  const warnings = [
    "Campos sensiveis da planilha permanecem fora da persistencia: certificado, senha certificado, senha prefeitura e codigo acesso_simples."
  ];
  const eligibleRows = input.parsedRows.filter((row) => row.isTargetCity);
  if (eligibleRows.length === 0 && input.mode === "commit") {
    throw new Error("NENHUM_REGISTRO_ELEGIVEL_PARA_COMMIT");
  }

  const rejectedRows: ImportSummary["rejectedRows"] = [];
  for (const row of eligibleRows) {
    const errors = collectRowValidationErrors(row);
    if (errors.length > 0) {
      rejectedRows.push({
        rowNumber: row.rowNumber,
        reasons: errors,
        city: row.city,
        name: row.name
      });
    }
  }

  const validEligibleRows = eligibleRows.filter((row) => collectRowValidationErrors(row).length === 0);
  const aggregateResult = aggregateCandidates(validEligibleRows);
  const duplicateRowsInFile = aggregateResult.duplicateRowsDetected;
  const candidates = aggregateResult.candidates;

  let existingClients: ExistingClientSnapshot[] = [];
  let databaseReachable = false;
  let databaseSource: ImportSummary["databaseSource"] = "none";
  const apiClient = input.dbCheckEnabled ? createInternalApiClient() : null;

  if (input.dbCheckEnabled) {
    existingClients = await apiClient!.loadExistingClients(input.context);
    databaseReachable = true;
    databaseSource = "internal-api";
  } else {
    warnings.push("Dry-run executado sem db-check; duplicidades ja existentes no banco nao foram validadas.");
  }

  if (input.executionKind === "sync-metadata-only") {
    if (!input.dbCheckEnabled) {
      throw new Error("SYNC_METADATA_ONLY_REQUIRES_DB_CHECK");
    }
    return executeMetadataSync({
      ...input,
      rejectedRows,
      validEligibleRows,
      duplicateRowsInFile,
      candidates,
      existingClients,
      apiClient: apiClient!
    });
  }

  return executeFullImport({
    ...input,
    rejectedRows,
    validEligibleRows,
    duplicateRowsInFile,
    candidates,
    existingClients,
    apiClient
  });
}

async function executeFullImport(input: {
  filePath: string;
  executionKind: ImportExecutionKind;
  mode: ImportMode;
  dbCheckEnabled: boolean;
  context: ImportContext;
  parsedRows: ParsedImportRow[];
  startedAt: Date;
  rejectedRows: ImportSummary["rejectedRows"];
  validEligibleRows: ParsedImportRow[];
  duplicateRowsInFile: number;
  candidates: ImportCandidate[];
  existingClients: ExistingClientSnapshot[];
  apiClient: ReturnType<typeof createInternalApiClient> | null;
}): Promise<ImportSummary> {
  const decisions: ImportDecision[] = [];
  let duplicateRowsInDatabase = 0;
  let createdTotal = 0;
  let updatedTotal = 0;
  let skippedTotal = 0;
  let wouldCreateTotal = 0;
  let wouldUpdateTotal = 0;
  let wouldSkipTotal = 0;

  for (const candidate of input.candidates) {
    const candidateErrors = collectCandidateValidationErrors(candidate);
    if (candidateErrors.length > 0) {
      decisions.push({
        candidateKey: candidate.key,
        clientId: null,
        action: "invalid",
        reasons: candidateErrors,
        rowNumbers: candidate.rowNumbers
      });
      for (const rowNumber of candidate.rowNumbers) {
        input.rejectedRows.push({
          rowNumber,
          reasons: candidateErrors,
          city: candidate.sourceCities[0] ?? null,
          name: candidate.name
        });
      }
      continue;
    }

    const matched = input.dbCheckEnabled ? findExistingClient(input.existingClients, candidate) : { client: null, conflictReasons: [] };
    if (matched.client) {
      duplicateRowsInDatabase += 1;
    }

    if (matched.conflictReasons.length > 0) {
      decisions.push({
        candidateKey: candidate.key,
        clientId: matched.client?.id ?? null,
        action: "skip",
        reasons: matched.conflictReasons,
        rowNumbers: candidate.rowNumbers
      });
      wouldSkipTotal += 1;
      skippedTotal += input.mode === "commit" ? 1 : 0;
      continue;
    }

    if (!matched.client) {
      wouldCreateTotal += 1;
      decisions.push({
        candidateKey: candidate.key,
        clientId: null,
        action: "create",
        reasons: [input.dbCheckEnabled ? "Cliente inexistente no sistema real" : "Dry-run sem banco: potencial criacao"],
        rowNumbers: candidate.rowNumbers
      });

      if (input.mode === "commit") {
        const created = await input.apiClient!.applyCandidate(input.context, candidate, null, {}, {});
        createdTotal += 1;
        decisions[decisions.length - 1].clientId = created.id;
        input.existingClients.push(mapExistingSnapshot(created));
      }
      continue;
    }

    const applied = buildUpdatePlan(matched.client, candidate);
    if (applied.changed) {
      wouldUpdateTotal += 1;
      decisions.push({
        candidateKey: candidate.key,
        clientId: matched.client.id,
        action: "update",
        reasons: applied.reasons,
        rowNumbers: candidate.rowNumbers
      });

      if (input.mode === "commit") {
        const updated = await input.apiClient!.applyCandidate(input.context, candidate, matched.client.id, matched.client.metadata, {});
        updatedTotal += 1;
        replaceExistingSnapshot(input.existingClients, mapExistingSnapshot(updated));
      }
    } else {
      wouldSkipTotal += 1;
      skippedTotal += input.mode === "commit" ? 1 : 0;
      decisions.push({
        candidateKey: candidate.key,
        clientId: matched.client.id,
        action: "skip",
        reasons: ["Registro ja refletia os dados importaveis relevantes"],
        rowNumbers: candidate.rowNumbers
      });
    }
  }

  return buildBaseSummary({
    input,
    duplicateRowsInDatabase,
    createdTotal,
    updatedTotal,
    skippedTotal,
    wouldCreateTotal,
    wouldUpdateTotal,
    wouldSkipTotal,
    decisions
  });
}

async function executeMetadataSync(input: {
  filePath: string;
  executionKind: ImportExecutionKind;
  mode: ImportMode;
  dbCheckEnabled: boolean;
  context: ImportContext;
  parsedRows: ParsedImportRow[];
  startedAt: Date;
  rejectedRows: ImportSummary["rejectedRows"];
  validEligibleRows: ParsedImportRow[];
  duplicateRowsInFile: number;
  candidates: ImportCandidate[];
  existingClients: ExistingClientSnapshot[];
  apiClient: ReturnType<typeof createInternalApiClient>;
}) {
  const decisions: ImportDecision[] = [];
  let duplicateRowsInDatabase = 0;
  let updatedTotal = 0;
  let skippedTotal = 0;
  let wouldUpdateTotal = 0;
  let wouldSkipTotal = 0;
  let totalMatched = 0;
  let totalNotFound = 0;
  const metadataSample: NonNullable<ImportSummary["metadataSync"]>["sample"] = [];

  for (const candidate of input.candidates) {
    const candidateErrors = collectCandidateValidationErrors(candidate);
    if (candidateErrors.length > 0) {
      decisions.push({
        candidateKey: candidate.key,
        clientId: null,
        action: "invalid",
        reasons: candidateErrors,
        rowNumbers: candidate.rowNumbers
      });
      for (const rowNumber of candidate.rowNumbers) {
        input.rejectedRows.push({
          rowNumber,
          reasons: candidateErrors,
          city: candidate.sourceCities[0] ?? null,
          name: candidate.name
        });
      }
      continue;
    }

    const matched = findExistingClient(input.existingClients, candidate);
    if (!matched.client) {
      totalNotFound += 1;
      decisions.push({
        candidateKey: candidate.key,
        clientId: null,
        action: "skip",
        reasons: ["Cliente nao encontrado para sincronizacao de metadata"],
        rowNumbers: candidate.rowNumbers
      });
      continue;
    }

    duplicateRowsInDatabase += 1;
    totalMatched += 1;

    if (matched.client.isTest || matched.client.processingBlocked) {
      wouldSkipTotal += 1;
      skippedTotal += input.mode === "commit" ? 1 : 0;
      decisions.push({
        candidateKey: candidate.key,
        clientId: matched.client.id,
        action: "skip",
        reasons: ["Cliente bloqueado/teste nao entra em sincronizacao de metadata"],
        rowNumbers: candidate.rowNumbers
      });
      continue;
    }

    const metadataPlan = buildMetadataOnlyPlan(matched.client, candidate);
    if (!metadataPlan.changedFields.length) {
      wouldSkipTotal += 1;
      skippedTotal += input.mode === "commit" ? 1 : 0;
      decisions.push({
        candidateKey: candidate.key,
        clientId: matched.client.id,
        action: "skip",
        reasons: ["Metadata de rastreabilidade ja padronizada"],
        rowNumbers: candidate.rowNumbers
      });
      continue;
    }

    wouldUpdateTotal += 1;
    decisions.push({
      candidateKey: candidate.key,
      clientId: matched.client.id,
      action: "update",
      reasons: [`Sincronizar metadata: ${metadataPlan.changedFields.join(", ")}`],
      rowNumbers: candidate.rowNumbers
    });
    if (metadataSample.length < 10) {
      metadataSample.push({
        clientId: matched.client.id,
        name: candidate.name,
        city: candidate.sourceCities[0] ?? candidate.metadata.normalizedCity ?? "SEM_CIDADE",
        emailMasked: maskEmail(candidate.email),
        changedFields: metadataPlan.changedFields
      });
    }

    if (input.mode === "commit") {
      const updated = await input.apiClient.applyCandidate(input.context, candidate, matched.client.id, matched.client.metadata, {
        metadataOnly: true
      });
      updatedTotal += 1;
      replaceExistingSnapshot(input.existingClients, mapExistingSnapshot(updated));
    }
  }

  return buildBaseSummary({
    input,
    duplicateRowsInDatabase,
    createdTotal: 0,
    updatedTotal,
    skippedTotal,
    wouldCreateTotal: 0,
    wouldUpdateTotal,
    wouldSkipTotal,
    decisions,
    metadataSync: {
      totalMatched,
      totalWouldUpdate: wouldUpdateTotal,
      totalWouldSkip: wouldSkipTotal,
      totalNotFound,
      fields: METADATA_SYNC_FIELDS,
      sample: metadataSample
    }
  });
}

function buildBaseSummary(args: {
  input: {
    filePath: string;
    executionKind: ImportExecutionKind;
    mode: ImportMode;
    dbCheckEnabled: boolean;
    context: ImportContext;
    parsedRows: ParsedImportRow[];
    startedAt: Date;
    rejectedRows: ImportSummary["rejectedRows"];
    validEligibleRows: ParsedImportRow[];
    duplicateRowsInFile: number;
  };
  duplicateRowsInDatabase: number;
  createdTotal: number;
  updatedTotal: number;
  skippedTotal: number;
  wouldCreateTotal: number;
  wouldUpdateTotal: number;
  wouldSkipTotal: number;
  decisions: ImportDecision[];
  metadataSync?: ImportSummary["metadataSync"];
}): ImportSummary {
  const finishedAt = new Date();
  return {
    executionKind: args.input.executionKind,
    mode: args.input.mode,
    filePath: args.input.filePath,
    tenantId: args.input.context.tenantId,
    workspaceId: args.input.context.workspaceId,
    dbCheckEnabled: args.input.dbCheckEnabled,
    databaseReachable: args.input.dbCheckEnabled,
    databaseSource: args.input.dbCheckEnabled ? "internal-api" : "none",
    startedAt: args.input.startedAt.toISOString(),
    finishedAt: finishedAt.toISOString(),
    totalRowsRead: args.input.parsedRows.length,
    ignoredByCity: args.input.parsedRows.length - args.input.validEligibleRows.length - uniqueRejectedRowCount(args.input.rejectedRows),
    eligibleTotal: args.input.parsedRows.filter((row) => row.isTargetCity).length,
    eligibleGoiania: args.input.validEligibleRows.filter((row) => row.normalizedCity === "GOIANIA").length + args.input.rejectedRows.filter((row) => row.city && normalizeCityLabel(row.city) === "GOIANIA").length,
    eligibleAparecida: args.input.validEligibleRows.filter((row) => row.normalizedCity === "APARECIDA DE GOIANIA").length + args.input.rejectedRows.filter((row) => row.city && normalizeCityLabel(row.city) === "APARECIDA DE GOIANIA").length,
    invalidTotal: uniqueRejectedRowCount(args.input.rejectedRows),
    duplicateRowsDetected: args.input.duplicateRowsInFile + args.duplicateRowsInDatabase,
    duplicateRowsInFile: args.input.duplicateRowsInFile,
    duplicateRowsInDatabase: args.duplicateRowsInDatabase,
    createdTotal: args.createdTotal,
    updatedTotal: args.updatedTotal,
    skippedTotal: args.skippedTotal,
    wouldCreateTotal: args.wouldCreateTotal,
    wouldUpdateTotal: args.wouldUpdateTotal,
    wouldSkipTotal: args.wouldSkipTotal,
    commitExecuted: args.input.mode === "commit",
    rejectedRows: dedupeRejectedRows(args.input.rejectedRows),
    decisions: args.decisions,
    samples: buildSafeSamples(args.input.validEligibleRows),
    warnings: [
      "Campos sensiveis da planilha permanecem fora da persistencia: certificado, senha certificado, senha prefeitura e codigo acesso_simples."
    ],
    metadataSync: args.metadataSync
  };
}

function aggregateCandidates(rows: ParsedImportRow[]) {
  const candidates: ImportCandidate[] = [];
  const aliasToCandidate = new Map<string, ImportCandidate>();
  let duplicateRowsDetected = 0;

  for (const row of rows) {
    const aliases = buildAliases(row);
    const existing =
      findAliasCandidate(aliasToCandidate, aliases.cnpj, "cnpj") ??
      findAliasCandidate(aliasToCandidate, aliases.cpf, "cpf") ??
      findAliasCandidate(aliasToCandidate, aliases.email, "email") ??
      findAliasCandidate(aliasToCandidate, aliases.namePhone, "namePhone");

    if (existing) {
      duplicateRowsDetected += 1;
      mergeRowIntoCandidate(existing, row, aliases);
      registerAliases(aliasToCandidate, existing, aliases);
      continue;
    }

    const candidate: ImportCandidate = {
      key:
        aliases.cnpj
          ? `cnpj:${aliases.cnpj}`
          : aliases.cpf
            ? `cpf:${aliases.cpf}`
            : aliases.email
              ? `email:${aliases.email}`
              : `name-phone:${aliases.namePhone ?? row.rowNumber}`,
      rowNumbers: [row.rowNumber],
      aliases,
      name: row.name ?? row.legalName ?? "Sem nome",
      legalName: row.legalName,
      email: row.email,
      phone: row.phone,
      cpf: row.cpf,
      cnpj: row.cnpj,
      primaryDocument: row.primaryDocument,
      primaryDocumentType: row.primaryDocumentType,
      state: row.state,
      metadata: { ...row.metadata },
      providerAccounts: row.providerAccount ? [row.providerAccount] : [],
      validationErrors: [...row.validationErrors],
      sourceCities: row.providerAccount ? [row.providerAccount.city] : []
    };
    candidates.push(candidate);
    registerAliases(aliasToCandidate, candidate, aliases);
  }

  return { candidates, duplicateRowsDetected };
}

function buildAliases(row: ParsedImportRow) {
  return {
    cnpj: row.cnpj ?? undefined,
    cpf: row.cpf ?? undefined,
    email: row.email ?? undefined,
    namePhone: normalizeNamePhoneKey(row.name, row.phone) ?? undefined
  };
}

function findAliasCandidate(map: Map<string, ImportCandidate>, value: string | undefined, prefix: string) {
  if (!value) {
    return null;
  }
  return map.get(`${prefix}:${value}`) ?? null;
}

function registerAliases(map: Map<string, ImportCandidate>, candidate: ImportCandidate, aliases: ReturnType<typeof buildAliases>) {
  if (aliases.cnpj) {
    map.set(`cnpj:${aliases.cnpj}`, candidate);
  }
  if (aliases.cpf) {
    map.set(`cpf:${aliases.cpf}`, candidate);
  }
  if (aliases.email) {
    map.set(`email:${aliases.email}`, candidate);
  }
  if (aliases.namePhone) {
    map.set(`namePhone:${aliases.namePhone}`, candidate);
  }
}

function mergeRowIntoCandidate(candidate: ImportCandidate, row: ParsedImportRow, aliases: ReturnType<typeof buildAliases>) {
  candidate.rowNumbers.push(row.rowNumber);
  candidate.aliases = {
    cnpj: candidate.aliases.cnpj ?? aliases.cnpj,
    cpf: candidate.aliases.cpf ?? aliases.cpf,
    email: candidate.aliases.email ?? aliases.email,
    namePhone: candidate.aliases.namePhone ?? aliases.namePhone
  };
  candidate.legalName = candidate.legalName ?? row.legalName;
  candidate.email = candidate.email ?? row.email;
  candidate.phone = candidate.phone ?? row.phone;
  candidate.cpf = candidate.cpf ?? row.cpf;
  candidate.cnpj = candidate.cnpj ?? row.cnpj;
  candidate.primaryDocument = candidate.primaryDocument ?? row.primaryDocument;
  candidate.primaryDocumentType = candidate.primaryDocumentType ?? row.primaryDocumentType;
  candidate.state = candidate.state ?? row.state;
  candidate.metadata = {
    ...row.metadata,
    ...candidate.metadata
  };
  if (row.providerAccount && !candidate.providerAccounts.some((item) => item.providerCode === row.providerAccount?.providerCode && item.providerIdentifier === row.providerAccount?.providerIdentifier)) {
    candidate.providerAccounts.push(row.providerAccount);
    candidate.sourceCities.push(row.providerAccount.city);
  }
  candidate.validationErrors.push(...row.validationErrors);
}

function findExistingClient(clients: ExistingClientSnapshot[], candidate: ImportCandidate) {
  const conflictReasons: string[] = [];
  const matched =
    (candidate.cnpj ? clients.find((item) => item.documentType === "CNPJ" && normalizeStoredDocument(item.document) === candidate.cnpj) : undefined) ??
    (candidate.cpf ? clients.find((item) => item.documentType === "CPF" && normalizeStoredDocument(item.document) === candidate.cpf) : undefined) ??
    (candidate.email ? clients.find((item) => item.email === candidate.email || item.contacts.some((contact) => contact.email === candidate.email)) : undefined) ??
    (candidate.aliases.namePhone
      ? clients.find((item) => normalizeNamePhoneKey(item.name, item.phone) === candidate.aliases.namePhone)
      : undefined) ??
    null;

  if (matched && candidate.primaryDocument) {
    const existingDocument = normalizeStoredDocument(matched.document);
    if (existingDocument && existingDocument !== candidate.primaryDocument) {
      conflictReasons.push("Cliente existente com documento divergente do registro importado");
    }
  }

  return { client: matched, conflictReasons };
}

function buildUpdatePlan(existing: ExistingClientSnapshot, candidate: ImportCandidate) {
  const reasons: string[] = [];
  const nextMetadata = buildClientMetadata(candidate, existing.metadata);
  const metadataChanged = JSON.stringify(nextMetadata) !== JSON.stringify(existing.metadata);
  const nameChanged = normalizePersonName(existing.name) !== normalizePersonName(candidate.name);
  const missingContactEmail = Boolean(candidate.email) && !existing.contacts.some((contact) => contact.email === candidate.email);
  const missingProviderAccounts = candidate.providerAccounts.filter((account) =>
    !existing.providerAccounts.some((item) => item.providerCode === account.providerCode && item.providerIdentifier === account.providerIdentifier)
  );

  if (nameChanged) {
    reasons.push("Nome atualizado a partir da planilha");
  }
  if (metadataChanged) {
    reasons.push("Metadata operacional atualizada");
  }
  if (missingContactEmail) {
    reasons.push("Contato financeiro ausente sera criado");
  }
  if (missingProviderAccounts.length > 0) {
    reasons.push("Novas contas operacionais serao vinculadas");
  }

  return { changed: reasons.length > 0, reasons };
}

function buildMetadataOnlyPlan(existing: ExistingClientSnapshot, candidate: ImportCandidate) {
  const nextMetadata = buildMetadataSyncPayload(existing.metadata, candidate);
  const changedFields: string[] = [];

  if (existing.source !== "spreadsheet") {
    changedFields.push("source");
  }
  if (existing.importSource !== IMPORT_SOURCE) {
    changedFields.push("importSource");
  }
  if (String(existing.metadata.importBatch ?? "") !== IMPORT_BATCH) {
    changedFields.push("metadata.importBatch");
  }
  if (String(existing.metadata.importedFrom ?? "") !== IMPORTED_FROM) {
    changedFields.push("metadata.importedFrom");
  }
  if (String(existing.metadata.lastImportSyncAt ?? "") !== String(nextMetadata.lastImportSyncAt ?? "")) {
    changedFields.push("metadata.lastImportSyncAt");
  }

  return { changedFields, nextMetadata };
}

function buildClientMetadata(candidate: ImportCandidate, current: Record<string, unknown>) {
  return {
    ...current,
    phone: candidate.phone ?? current.phone ?? null,
    receivesTaxEmails: candidate.email ? true : current.receivesTaxEmails ?? false,
    primaryEmail: candidate.email ?? current.primaryEmail ?? null,
    legalName: candidate.legalName ?? current.legalName ?? null,
    city: candidate.metadata.city ?? current.city ?? null,
    normalizedCity: candidate.metadata.normalizedCity ?? current.normalizedCity ?? null,
    state: candidate.state ?? current.state ?? null,
    ibgeCode: candidate.metadata.ibgeCode ?? current.ibgeCode ?? null,
    cnae: candidate.metadata.cnae ?? current.cnae ?? null,
    municipalServiceCode: candidate.metadata.municipalServiceCode ?? current.municipalServiceCode ?? null,
    serviceListItem: candidate.metadata.serviceListItem ?? current.serviceListItem ?? null,
    aedf: candidate.metadata.aedf ?? current.aedf ?? null,
    taxRegime: candidate.metadata.taxRegime ?? current.taxRegime ?? null,
    suspensionDate: candidate.metadata.suspensionDate ?? current.suspensionDate ?? null,
    subscriptionStartedAt: candidate.metadata.subscriptionStartedAt ?? current.subscriptionStartedAt ?? null,
    subscriptionStatusLabel: candidate.metadata.subscriptionStatusLabel ?? current.subscriptionStatusLabel ?? null,
    subscriptionActive: candidate.metadata.subscriptionActive ?? current.subscriptionActive ?? null,
    issuesInvoiceInApp: candidate.metadata.issuesInvoiceInApp ?? current.issuesInvoiceInApp ?? null,
    cityHallLogin: candidate.metadata.cityHallLogin ?? current.cityHallLogin ?? null,
    source: "spreadsheet",
    importSource: IMPORT_SOURCE,
    importBatch: candidate.metadata.importBatch ?? current.importBatch ?? IMPORT_BATCH,
    importedFrom: IMPORTED_FROM,
    importSourceRows: candidate.rowNumbers
  };
}

function buildMetadataSyncPayload(current: Record<string, unknown>, candidate: ImportCandidate) {
  return {
    ...current,
    source: "spreadsheet",
    importSource: IMPORT_SOURCE,
    importBatch: IMPORT_BATCH,
    importedFrom: IMPORTED_FROM,
    lastImportSyncAt: new Date().toISOString()
  };
}

function createInternalApiClient() {
  const baseUrl = normalizeApiBaseUrl(process.env.INTERNAL_API_BASE_URL ?? DEFAULT_API_BASE_URL);
  const token = (process.env.INTERNAL_API_TOKEN ?? "").trim();

  if (!token) {
    throw new Error("INTERNAL_API_TOKEN_MISSING");
  }

  return {
    async loadExistingClients(context: ImportContext): Promise<ExistingClientSnapshot[]> {
      const payload = await requestJson<any[]>(`${baseUrl}/api/v1/internal/contact-import/clients`, token, {
        tenantId: context.tenantId,
        workspaceId: context.workspaceId
      });
      return payload.map(mapExistingSnapshot);
    },

    async applyCandidate(
      context: ImportContext,
      candidate: ImportCandidate,
      existingClientId: string | null,
      baseMetadata: Record<string, unknown>,
      options?: { metadataOnly?: boolean }
    ) {
      const metadata = options?.metadataOnly ? buildMetadataSyncPayload(baseMetadata, candidate) : buildClientMetadata(candidate, baseMetadata);
      return requestJson<any>(`${baseUrl}/api/v1/internal/contact-import/apply`, token, {
        tenantId: context.tenantId,
        workspaceId: context.workspaceId,
        metadataOnly: options?.metadataOnly === true,
        candidate: {
          existingClientId,
          name: candidate.name,
          legalName: candidate.legalName,
          email: candidate.email,
          phone: candidate.phone,
          cpf: candidate.cpf,
          cnpj: candidate.cnpj,
          primaryDocument: candidate.primaryDocument,
          primaryDocumentType: candidate.primaryDocumentType,
          state: candidate.state,
          metadata,
          providerAccounts: candidate.providerAccounts.map((account) => ({
            providerCode: account.providerCode,
            providerIdentifier: account.providerIdentifier,
            identifierType: account.identifierType,
            metadata: account.metadata
          }))
        }
      });
    }
  };
}

async function requestJson<T>(url: string, token: string, body: Record<string, unknown>): Promise<T> {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-internal-api-token": token
    },
    body: JSON.stringify(body)
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`INTERNAL_API_ERROR_${response.status}: ${text}`);
  }

  return response.json() as Promise<T>;
}

function mapExistingSnapshot(client: any): ExistingClientSnapshot {
  const metadata = asRecord(client.metadata);
  return {
    id: client.id,
    name: client.name,
    normalizedName: normalizePersonName(client.name),
    document: client.document,
    documentType: client.documentType as "CPF" | "CNPJ",
    status: client.status,
    source: client.source ?? null,
    importSource: client.importSource ?? null,
    isTest: client.isTest === true,
    processingBlocked: client.processingBlocked === true,
    processingBlockedReason: client.processingBlockedReason ?? null,
    phone: typeof metadata.phone === "string" ? metadata.phone : null,
    email: typeof metadata.primaryEmail === "string" ? normalizeEmail(metadata.primaryEmail) : null,
    contacts: Array.isArray(client.contacts)
      ? client.contacts.map((contact: any) => ({
          id: contact.id,
          email: contact.email,
          name: contact.name ?? null,
          isPrimary: Boolean(contact.isPrimary),
          isBilling: Boolean(contact.isBilling),
          isActive: Boolean(contact.isActive),
          receivesTaxEmails: contact.receivesTaxEmails !== false
        }))
      : [],
    providerAccounts: Array.isArray(client.providerAccounts)
      ? client.providerAccounts.map((account: any) => ({
          id: account.id,
          providerCode: account.providerCode,
          providerIdentifier: String(account.providerIdentifier),
          status: account.status
        }))
      : [],
    metadata
  };
}

function replaceExistingSnapshot(items: ExistingClientSnapshot[], next: ExistingClientSnapshot) {
  const index = items.findIndex((item) => item.id === next.id);
  if (index >= 0) {
    items[index] = next;
    return;
  }
  items.push(next);
}

function buildSafeSamples(rows: ParsedImportRow[]): ImportSummarySample[] {
  return rows.slice(0, 5).map((row) => ({
    rowNumbers: [row.rowNumber],
    name: row.name ?? row.legalName ?? "Sem nome",
    city: row.normalizedCity,
    emailMasked: maskEmail(row.email),
    phoneMasked: maskPhone(row.phone),
    cpfMasked: maskIdentifier(row.cpf),
    cnpjMasked: maskIdentifier(row.cnpj),
    providerAccounts: row.providerAccount
      ? [
          {
            providerCode: row.providerAccount.providerCode,
            providerIdentifierMasked: maskIdentifier(row.providerAccount.providerIdentifier) ?? "***"
          }
        ]
      : []
  }));
}

function uniqueRejectedRowCount(rejectedRows: ImportSummary["rejectedRows"]) {
  return new Set(rejectedRows.map((item) => item.rowNumber)).size;
}

function dedupeRejectedRows(rejectedRows: ImportSummary["rejectedRows"]) {
  const map = new Map<number, ImportSummary["rejectedRows"][number]>();
  for (const item of rejectedRows) {
    const existing = map.get(item.rowNumber);
    if (!existing) {
      map.set(item.rowNumber, item);
      continue;
    }
    map.set(item.rowNumber, {
      ...existing,
      reasons: [...new Set([...existing.reasons, ...item.reasons])]
    });
  }
  return [...map.values()].sort((a, b) => a.rowNumber - b.rowNumber);
}

function normalizeCityLabel(value: string) {
  const label = value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toUpperCase().replace(/\s+/g, " ").trim();
  if (label.includes("APARECIDA")) {
    return "APARECIDA DE GOIANIA";
  }
  if (label.includes("GOIANIA")) {
    return "GOIANIA";
  }
  return label;
}
