import type { ImportCandidate, ParsedImportRow } from "./contact-import.types";

export function collectRowValidationErrors(row: ParsedImportRow): string[] {
  return [...row.validationErrors];
}

export function collectCandidateValidationErrors(candidate: ImportCandidate): string[] {
  const errors = new Set(candidate.validationErrors);

  if (!candidate.name) {
    errors.add("Nome identificavel ausente");
  }

  if (!candidate.primaryDocument) {
    errors.add("Documento principal ausente");
  }

  if (candidate.providerAccounts.length === 0) {
    errors.add("Nenhuma conta operacional elegivel foi derivada");
  }

  return [...errors];
}
