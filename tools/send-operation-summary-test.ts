import { existsSync, readdirSync, readFileSync, statSync } from "fs";
import path from "path";
import { buildDailySummaryEmail } from "../apps/fiscal-worker/src/services/daily-batch/operation-summary-email.util.ts";
import { OperationNotificationService } from "../apps/fiscal-worker/src/services/daily-batch/operation-notification.service.ts";

type SummaryFile = {
  date?: string;
  status?: string;
  cityOrder?: string[];
  reportPath?: string;
  markdownReportPath?: string;
  storageMarkdownPath?: string;
  totals?: {
    eligible?: number;
    consulted?: number;
    sent?: number;
    errors?: number;
  };
  cities?: Record<string, {
    cityCode?: string;
    providerLabel?: string;
    status?: string;
    stats?: {
      eligible?: number;
      consulted?: number;
      noDebts?: number;
      withDebts?: number;
      pdfValid?: number;
      sent?: number;
      simulatedDispatches?: number;
      blocked?: number;
      errors?: number;
    };
    failureTypes?: Record<string, number>;
    errors?: Array<Record<string, unknown>>;
  } | null>;
};

async function main() {
  validateSafetyEnv();

  const source = loadLatestRealSummary() ?? buildFakeSummary();
  const email = buildDailySummaryEmail({
    date: source.date,
    globalStatus: source.globalStatus,
    executionOrder: source.executionOrder,
    reportPath: source.reportPath,
    municipalities: source.municipalities,
    expectedTotals: source.expectedTotals
  });

  const notifications = new OperationNotificationService();
  const result = await notifications.sendSummary({
    subject: email.subject,
    bodyText: email.bodyText,
    bodyHtml: email.bodyHtml
  });

  console.log(JSON.stringify({
    commandSuggested: "docker compose exec worker pnpm exec ts-node --transpile-only /app/tools/send-operation-summary-test.ts",
    summarySource: source.kind,
    summaryPath: source.summaryPath ?? null,
    subject: email.subject,
    recipient: process.env.OPERATION_SUMMARY_EMAIL?.trim() ?? null,
    htmlIncluded: Boolean(email.bodyHtml?.trim()),
    textIncluded: Boolean(email.bodyText.trim()),
    emailTestMode: process.env.EMAIL_TEST_MODE,
    allowRealRecipients: process.env.EMAIL_ALLOW_REAL_RECIPIENTS,
    sent: result.sent,
    providerMessageId: result.providerMessageId ?? null,
    httpStatus: "httpStatus" in result ? result.httpStatus ?? null : null
  }, null, 2));

  if (!result.sent) {
    process.exit(1);
  }
}

function validateSafetyEnv() {
  const emailTestMode = String(process.env.EMAIL_TEST_MODE ?? "").trim().toLowerCase();
  const allowRealRecipients = String(process.env.EMAIL_ALLOW_REAL_RECIPIENTS ?? "").trim().toLowerCase();
  const recipient = process.env.OPERATION_SUMMARY_EMAIL?.trim();

  if (emailTestMode !== "true") {
    throw new Error("EMAIL_TEST_MODE_MUST_BE_TRUE");
  }
  if (allowRealRecipients !== "false") {
    throw new Error("EMAIL_ALLOW_REAL_RECIPIENTS_MUST_BE_FALSE");
  }
  if (!recipient) {
    throw new Error("OPERATION_SUMMARY_EMAIL_MISSING");
  }
}

function loadLatestRealSummary() {
  const root = path.resolve(process.cwd(), "storage", "reports", "daily");
  if (!existsSync(root)) {
    return null;
  }

  const summaryFiles = collectSummaryFiles(root);
  if (!summaryFiles.length) {
    return null;
  }

  const latest = summaryFiles
    .map((filePath) => ({
      filePath,
      content: JSON.parse(readFileSync(filePath, "utf8")) as SummaryFile
    }))
    .sort((left, right) => left.filePath.localeCompare(right.filePath))
    .at(-1);

  if (!latest?.content.date || !latest.content.status) {
    return null;
  }

  const cities = latest.content.cities ?? {};
  return {
    kind: "real",
    summaryPath: latest.filePath,
    date: latest.content.date,
    globalStatus: latest.content.status,
    executionOrder: latest.content.cityOrder ?? ["APARECIDA_DE_GOIANIA", "GOIANIA"],
    reportPath: latest.content.markdownReportPath ?? latest.content.reportPath ?? latest.content.storageMarkdownPath ?? undefined,
    municipalities: [
      cities.APARECIDA_DE_GOIANIA ? {
        cityCode: "APARECIDA_DE_GOIANIA",
        providerLabel: cities.APARECIDA_DE_GOIANIA.providerLabel,
        status: cities.APARECIDA_DE_GOIANIA.status,
        stats: cities.APARECIDA_DE_GOIANIA.stats,
        failureTypes: cities.APARECIDA_DE_GOIANIA.failureTypes,
        errors: cities.APARECIDA_DE_GOIANIA.errors
      } : null,
      cities.GOIANIA ? {
        cityCode: "GOIANIA",
        providerLabel: cities.GOIANIA.providerLabel,
        status: cities.GOIANIA.status,
        stats: cities.GOIANIA.stats,
        failureTypes: cities.GOIANIA.failureTypes,
        errors: cities.GOIANIA.errors
      } : null
    ],
    expectedTotals: {
      eligible: latest.content.totals?.eligible,
      consulted: latest.content.totals?.consulted,
      sent: latest.content.totals?.sent,
      errors: latest.content.totals?.errors
    }
  };
}

function collectSummaryFiles(root: string) {
  const files: string[] = [];
  for (const dateDir of safeReadDir(root)) {
    const datePath = path.join(root, dateDir);
    if (!isDirectory(datePath)) {
      continue;
    }
    for (const runDir of safeReadDir(datePath)) {
      const runPath = path.join(datePath, runDir);
      if (!isDirectory(runPath)) {
        continue;
      }
      const candidate = path.join(datePath, runDir, "daily-municipal-validation-summary.json");
      if (existsSync(candidate)) {
        files.push(candidate);
      }
    }
  }
  return files;
}

function buildFakeSummary() {
  return {
    kind: "fake",
    summaryPath: null,
    date: "2026-06-27",
    globalStatus: "COMPLETED_WITH_FAILURES",
    executionOrder: ["APARECIDA_DE_GOIANIA", "GOIANIA"],
    reportPath: "docs/release/daily/RELATORIO_DIARIO_TAXAS_2026-06-27.md",
    municipalities: [
      {
        cityCode: "APARECIDA_DE_GOIANIA",
        providerLabel: "Aparecida de Goiania",
        status: "COMPLETED",
        stats: {
          eligible: 3,
          consulted: 3,
          noDebts: 0,
          withDebts: 3,
          pdfValid: 3,
          sent: 3,
          simulatedDispatches: 3,
          blocked: 0,
          errors: 0
        },
        failureTypes: {},
        errors: []
      },
      {
        cityCode: "GOIANIA",
        providerLabel: "Goiania",
        status: "GOIANIA_FATAL_PROVIDER_ERROR",
        stats: {
          eligible: 3,
          consulted: 0,
          noDebts: 0,
          withDebts: 0,
          pdfValid: 0,
          sent: 0,
          simulatedDispatches: 0,
          blocked: 3,
          errors: 1
        },
        failureTypes: {
          GOIANIA_FATAL_PROVIDER_ERROR: 1
        },
        errors: [
          {
            errorMessage: "DNS lookup failed"
          }
        ]
      }
    ],
    expectedTotals: {
      eligible: 6,
      consulted: 3,
      sent: 3,
      errors: 1
    }
  };
}

function safeReadDir(target: string) {
  return existsSync(target) ? readdirSync(target) : [];
}

function isDirectory(target: string) {
  return existsSync(target) && statSync(target).isDirectory();
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
