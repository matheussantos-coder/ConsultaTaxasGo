import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { ImportSummary } from "./contact-import.types";

export const DEFAULT_REPORT_PATH = path.resolve(
  process.cwd(),
  "docs",
  "imports",
  "RELATORIO_IMPORTACAO_CONTATOS_GOIANIA_APARECIDA.md"
);

export function writeImportReport(summary: ImportSummary, reportPath = DEFAULT_REPORT_PATH) {
  mkdirSync(path.dirname(reportPath), { recursive: true });
  writeFileSync(reportPath, buildMarkdown(summary), "utf8");
  return reportPath;
}

function buildMarkdown(summary: ImportSummary) {
  return summary.executionKind === "sync-metadata-only" ? buildMetadataSyncMarkdown(summary) : buildFullImportMarkdown(summary);
}

function buildMetadataSyncMarkdown(summary: ImportSummary) {
  const lines: string[] = [];
  lines.push("# RELATORIO_IMPORTACAO_CONTATOS_GOIANIA_APARECIDA");
  lines.push("");
  lines.push("## 1. Resumo executivo");
  lines.push("");
  lines.push("- Motivo da sincronizacao: padronizar rastreabilidade dos clientes ja importados sem alterar dados operacionais.");
  lines.push(`- Arquivo fonte: \`${summary.filePath}\``);
  lines.push(`- Modo executado: \`${summary.mode}\``);
  lines.push(`- Contexto alvo: tenant \`${summary.tenantId}\`, workspace \`${summary.workspaceId}\``);
  lines.push(`- Inicio: ${summary.startedAt}`);
  lines.push(`- Fim: ${summary.finishedAt}`);
  lines.push(`- Banco consultado: ${summary.databaseReachable ? `sim (${summary.databaseSource})` : "nao"}`);
  lines.push(`- Commit executado: ${summary.commitExecuted ? "sim" : "nao"}`);
  lines.push("");
  lines.push("## 2. Campos sincronizados");
  lines.push("");
  for (const field of summary.metadataSync?.fields ?? []) {
    lines.push(`- \`${field}\``);
  }
  lines.push("");
  lines.push("## 3. Garantia operacional");
  lines.push("");
  lines.push("- Nenhum cliente novo e criado neste modo.");
  lines.push("- Nenhum nome, razao social, CPF, CNPJ, telefone, e-mail, inscricao municipal, provider account, status, `isTest` ou `processingBlocked` e alterado.");
  lines.push("- Clientes bloqueados/teste sao ignorados neste modo.");
  lines.push("");
  lines.push("## 4. Totais da sincronizacao");
  lines.push("");
  lines.push(`- Total de linhas lidas: ${summary.totalRowsRead}`);
  lines.push(`- Total elegivel: ${summary.eligibleTotal}`);
  lines.push(`- Total encontrado no banco: ${summary.metadataSync?.totalMatched ?? 0}`);
  lines.push(`- Total que teria metadata atualizada: ${summary.metadataSync?.totalWouldUpdate ?? 0}`);
  lines.push(`- Total sem alteracao: ${summary.metadataSync?.totalWouldSkip ?? 0}`);
  lines.push(`- Total nao encontrado: ${summary.metadataSync?.totalNotFound ?? 0}`);
  lines.push(`- Atualizados nesta execucao: ${summary.updatedTotal}`);
  lines.push(`- Ignorados nesta execucao: ${summary.skippedTotal}`);
  lines.push("");
  lines.push("## 5. Amostra mascarada");
  lines.push("");
  if (!summary.metadataSync?.sample.length) {
    lines.push("- Nenhum registro com metadata pendente nesta execucao.");
  } else {
    for (const sample of summary.metadataSync.sample) {
      lines.push(`- ${sample.clientId} | ${sample.name} | ${sample.city} | email ${sample.emailMasked ?? "-"} | campos ${sample.changedFields.join(", ")}`);
    }
  }
  lines.push("");
  lines.push("## 6. Dry-run e idempotencia");
  lines.push("");
  lines.push("- Dry-run esperado deste modo:");
  lines.push("```bash");
  lines.push(`pnpm import:contacts --file "${summary.filePath}" --sync-metadata-only --dry-run --db-check`);
  lines.push("```");
  lines.push("- Commit deste modo:");
  lines.push("```bash");
  lines.push(`pnpm import:contacts --file "${summary.filePath}" --sync-metadata-only --commit`);
  lines.push("```");
  lines.push("- Validacao final da importacao principal:");
  lines.push("```bash");
  lines.push(`pnpm import:contacts --file "${summary.filePath}" --dry-run --db-check`);
  lines.push("```");
  lines.push("");
  return lines.join("\n");
}

function buildFullImportMarkdown(summary: ImportSummary) {
  const lines: string[] = [];
  lines.push("# RELATORIO_IMPORTACAO_CONTATOS_GOIANIA_APARECIDA");
  lines.push("");
  lines.push("## Resumo executivo");
  lines.push("");
  lines.push("- Status anterior: importador existia, mas ainda precisava falhar corretamente antes de qualquer commit inseguro.");
  lines.push(`- Modo executado nesta validacao: ${summary.mode}`);
  lines.push(`- Arquivo fonte: \`${summary.filePath}\``);
  lines.push(`- Contexto alvo: tenant \`${summary.tenantId}\`, workspace \`${summary.workspaceId}\``);
  lines.push(`- Inicio: ${summary.startedAt}`);
  lines.push(`- Fim: ${summary.finishedAt}`);
  lines.push(`- Apenas Goiania e Aparecida de Goiania foram consideradas: sim`);
  lines.push(`- db-check habilitado: ${summary.dbCheckEnabled ? "sim" : "nao"}`);
  lines.push(`- Banco consultado nesta execucao: ${summary.databaseReachable ? `sim (${summary.databaseSource})` : "nao"}`);
  lines.push(`- Commit executado nesta execucao: ${summary.commitExecuted ? "sim" : "nao"}`);
  lines.push("");
  lines.push("## Totais da execucao atual");
  lines.push("");
  lines.push(`- Total de linhas lidas: ${summary.totalRowsRead}`);
  lines.push(`- Total de registros elegiveis: ${summary.eligibleTotal}`);
  lines.push(`- Total de Goiania: ${summary.eligibleGoiania}`);
  lines.push(`- Total de Aparecida de Goiania: ${summary.eligibleAparecida}`);
  lines.push(`- Total ignorado por cidade: ${summary.ignoredByCity}`);
  lines.push(`- Total invalido: ${summary.invalidTotal}`);
  lines.push(`- Duplicados internos da planilha: ${summary.duplicateRowsInFile}`);
  lines.push(`- Duplicados ja existentes no banco/sistema: ${summary.duplicateRowsInDatabase}`);
  lines.push(`- Registros que seriam criados: ${summary.wouldCreateTotal}`);
  lines.push(`- Registros que seriam atualizados: ${summary.wouldUpdateTotal}`);
  lines.push(`- Registros que seriam ignorados: ${summary.wouldSkipTotal}`);
  lines.push(`- Criados nesta execucao: ${summary.createdTotal}`);
  lines.push(`- Atualizados nesta execucao: ${summary.updatedTotal}`);
  lines.push(`- Ignorados nesta execucao: ${summary.skippedTotal}`);
  lines.push("");
  return lines.join("\n");
}
