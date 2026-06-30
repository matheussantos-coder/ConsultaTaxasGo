import path from "node:path";
import { runContactImport } from "./contact-import.service";
import { DEFAULT_REPORT_PATH, writeImportReport } from "./contact-import.report";

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args.filePath || (!args.dryRun && !args.commit)) {
    printUsage();
    process.exit(args.help ? 0 : 1);
  }

  if (args.dryRun && args.commit) {
    throw new Error("Escolha apenas um modo: --dry-run ou --commit");
  }

  const summary = await runContactImport({
    filePath: path.resolve(process.cwd(), args.filePath),
    mode: args.commit ? "commit" : "dry-run",
    dbCheck: args.dbCheck,
    tenantId: args.tenantId,
    workspaceId: args.workspaceId,
    executionKind: args.syncMetadataOnly ? "sync-metadata-only" : "full-import"
  });

  const reportPath = writeImportReport(summary, DEFAULT_REPORT_PATH);

  console.log(JSON.stringify({
    executionKind: summary.executionKind,
    mode: summary.mode,
    filePath: summary.filePath,
    dbCheckEnabled: summary.dbCheckEnabled,
    databaseReachable: summary.databaseReachable,
    databaseSource: summary.databaseSource,
    totalRowsRead: summary.totalRowsRead,
    eligibleTotal: summary.eligibleTotal,
    eligibleGoiania: summary.eligibleGoiania,
    eligibleAparecida: summary.eligibleAparecida,
    ignoredByCity: summary.ignoredByCity,
    invalidTotal: summary.invalidTotal,
    duplicateRowsDetected: summary.duplicateRowsDetected,
    duplicateRowsInFile: summary.duplicateRowsInFile,
    duplicateRowsInDatabase: summary.duplicateRowsInDatabase,
    createdTotal: summary.createdTotal,
    updatedTotal: summary.updatedTotal,
    skippedTotal: summary.skippedTotal,
    wouldCreateTotal: summary.wouldCreateTotal,
    wouldUpdateTotal: summary.wouldUpdateTotal,
    wouldSkipTotal: summary.wouldSkipTotal,
    metadataSync: summary.metadataSync ?? null,
    sample: summary.samples,
    reportPath
  }, null, 2));
}

function parseArgs(argv: string[]) {
  const args: {
    filePath?: string;
    dryRun?: boolean;
    commit?: boolean;
    dbCheck?: boolean;
    help?: boolean;
    tenantId?: string;
    workspaceId?: string;
    syncMetadataOnly?: boolean;
  } = {};

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === "--file") {
      args.filePath = argv[index + 1];
      index += 1;
      continue;
    }
    if (token === "--dry-run") {
      args.dryRun = true;
      continue;
    }
    if (token === "--commit") {
      args.commit = true;
      continue;
    }
    if (token === "--db-check") {
      args.dbCheck = true;
      continue;
    }
    if (token === "--tenant-id") {
      args.tenantId = argv[index + 1];
      index += 1;
      continue;
    }
    if (token === "--workspace-id") {
      args.workspaceId = argv[index + 1];
      index += 1;
      continue;
    }
    if (token === "--sync-metadata-only") {
      args.syncMetadataOnly = true;
      continue;
    }
    if (token === "--help" || token === "-h") {
      args.help = true;
    }
  }

  return args;
}

function printUsage() {
  console.log(`Uso:
  pnpm import:contacts --file "./data/Dados_para_Apuracao.xlsx" --dry-run
  pnpm import:contacts --file "./data/Dados_para_Apuracao.xlsx" --dry-run --db-check
  pnpm import:contacts --file "./data/Dados_para_Apuracao.xlsx" --commit
  pnpm import:contacts --file "./data/Dados_para_Apuracao.xlsx" --dry-run --db-check --tenant-id "<tenant>" --workspace-id "<workspace>"
  pnpm import:contacts --file "./data/Dados_para_Apuracao.xlsx" --sync-metadata-only --dry-run --db-check
  pnpm import:contacts --file "./data/Dados_para_Apuracao.xlsx" --sync-metadata-only --commit`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
