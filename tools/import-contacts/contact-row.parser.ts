import { isValidDocument } from "../../apps/fiscal-gateway-api/src/modules/clients/client-validation.util";
import { isTargetCity, normalizeCity } from "./contact-city-normalizer";
import type { ParsedImportRow, RawSpreadsheetRow } from "./contact-import.types";
import {
  digitsOnly,
  normalizeEmail,
  parseBooleanLike,
  parseExcelDate,
  safeString
} from "./contact-import.utils";

const IMPORT_SOURCE = "Dados_para_Apuracao_20260615";
const IMPORT_BATCH = "goiania_aparecida_20260615";

export function parseContactImportRow(rowNumber: number, raw: RawSpreadsheetRow): ParsedImportRow {
  const city = safeString(raw["cidade"]);
  const normalizedCity = normalizeCity(city);
  const cpf = digitsOnly(raw["cpf"]) || null;
  const cnpj = digitsOnly(raw["cnpj"]) || null;
  const email = normalizeEmail(raw["email"]) || null;
  const phone = digitsOnly(raw["telefone"]) || null;
  const legalName = safeString(raw["razao social"]);
  const clientName = safeString(raw["cliente"]);
  const displayName = clientName ?? legalName;
  const state = safeString(raw["uf"]);
  const isCityEligible = isTargetCity(city);
  const providerCode = normalizedCity === "GOIANIA" ? "goiania" : normalizedCity === "APARECIDA DE GOIANIA" ? "aparecida" : null;

  let primaryDocument: string | null = null;
  let primaryDocumentType: "CPF" | "CNPJ" | null = null;

  if (cnpj && isValidDocument(cnpj, "CNPJ")) {
    primaryDocument = cnpj;
    primaryDocumentType = "CNPJ";
  } else if (cpf && isValidDocument(cpf, "CPF")) {
    primaryDocument = cpf;
    primaryDocumentType = "CPF";
  }

  const providerIdentifier =
    providerCode === "goiania"
      ? digitsOnly(raw["inscricao municipal"]) || null
      : providerCode === "aparecida"
        ? primaryDocument
        : null;

  const providerAccount = providerCode && providerIdentifier
    ? {
        providerCode,
        providerIdentifier,
        identifierType: providerCode === "goiania" ? "inscricao_municipal" as const : "cpf_cnpj" as const,
        city: normalizedCity as "GOIANIA" | "APARECIDA DE GOIANIA",
        municipalRegistrationSource: safeString(raw["inscricao municipal"]),
        metadata: {
          providerCode,
          providerIdentifier,
          identifierType: providerCode === "goiania" ? "inscricao_municipal" : "cpf_cnpj",
          city: normalizedCity,
          municipalRegistrationSource: safeString(raw["inscricao municipal"]),
          ibgeCode: safeString(raw["ibge"]),
          cnae: safeString(raw["cnae"]),
          municipalServiceCode: safeString(raw["codigo servico_municipal"]),
          serviceListItem: safeString(raw["item lista_servico"]),
          aedf: safeString(raw["aedf"])
        }
      }
    : null;

  const validationErrors: string[] = [];

  if (!displayName) {
    validationErrors.push("Nome identificavel ausente");
  }

  if (!city) {
    validationErrors.push("Cidade ausente");
  }

  if (isCityEligible && !primaryDocument) {
    validationErrors.push("CPF/CNPJ valido ausente para criacao segura");
  }

  if (isCityEligible && !providerAccount) {
    validationErrors.push("Nao foi possivel derivar a conta operacional do provider");
  }

  return {
    rowNumber,
    raw,
    name: displayName,
    legalName,
    email,
    phone,
    cpf,
    cnpj,
    city,
    normalizedCity,
    state,
    ibgeCode: safeString(raw["ibge"]),
    isTargetCity: isCityEligible,
    primaryDocument,
    primaryDocumentType,
    providerAccount,
    metadata: {
      legalName,
      city,
      normalizedCity,
      state,
      ibgeCode: safeString(raw["ibge"]),
      cnae: safeString(raw["cnae"]),
      municipalServiceCode: safeString(raw["codigo servico_municipal"]),
      serviceListItem: safeString(raw["item lista_servico"]),
      aedf: safeString(raw["aedf"]),
      taxRegime: safeString(raw["regime tributacao"]),
      suspensionDate: parseExcelDate(raw["data suspensao"]),
      subscriptionStartedAt: parseExcelDate(raw["data inicio_assinatura"]),
      subscriptionStatusLabel: safeString(raw["assinatura ativa"]),
      subscriptionActive: parseBooleanLike(raw["assinatura ativa"]),
      issuesInvoiceInApp: parseBooleanLike(raw["emite nota_app"]),
      cityHallLogin: safeString(raw["login prefeitura"]),
      source: "spreadsheet",
      importSource: IMPORT_SOURCE,
      importBatch: IMPORT_BATCH,
      importedFrom: "FASE_IMPORTACAO_CONTATOS_GOIANIA_APARECIDA"
    },
    sensitiveFlags: {
      hasCertificateUrl: Boolean(safeString(raw["certificado"])),
      hasCertificatePassword: Boolean(safeString(raw["senha certificado"])),
      hasCityHallPassword: Boolean(safeString(raw["senha prefeitura"])),
      hasSimpleAccessCode: Boolean(safeString(raw["codigo acesso_simples"]))
    },
    validationErrors
  };
}
