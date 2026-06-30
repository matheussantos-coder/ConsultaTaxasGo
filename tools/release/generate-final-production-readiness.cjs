const fs = require("node:fs");
const path = require("node:path");
const { PrismaClient } = require("@prisma/client");
const { Queue } = require(resolveModule("bullmq"));
const IORedis = require(resolveModule("ioredis"));

loadProjectEnv();

const DATE_KEY = process.argv[2] || new Date().toISOString().slice(0, 10);
const PROJECT_ROOT = process.cwd();
const STORAGE_REPORT_PATH = path.resolve(PROJECT_ROOT, "storage", "reports", "final-production-readiness-report.json");
const CLIENTS_PATH = path.resolve(PROJECT_ROOT, "eligible-production-clients.json");
const MARKDOWN_PATH = path.resolve(PROJECT_ROOT, "docs", "release", "RELATORIO_FINAL_PRODUCAO_CONTROLADA.md");

async function main() {
  const prisma = new PrismaClient();
  const connection = new IORedis(process.env.REDIS_URL ?? "redis://redis:6379", {
    maxRetriesPerRequest: null
  });

  try {
    const completion = readJsonSafe(path.resolve(PROJECT_ROOT, "storage", "reports", "daily", DATE_KEY, "completed.json"));
    if (!completion?.batchId) {
      throw new Error(`COMPLETED_BATCH_NOT_FOUND_FOR_${DATE_KEY}`);
    }

    const batchId = completion.batchId;
    const summaryPath = path.resolve(PROJECT_ROOT, "storage", "reports", "daily", DATE_KEY, batchId, "daily-municipal-validation-summary.json");
    const summary = readJsonSafe(summaryPath);
    if (!summary) {
      throw new Error(`SUMMARY_NOT_FOUND_FOR_${batchId}`);
    }

    const queues = await inspectQueues(connection);
    const latestDlq = readJsonSafe(path.resolve(PROJECT_ROOT, "storage", "reports", "daily", DATE_KEY, batchId, "consultations-dlq-analysis.json"));
    const consultations = await prisma.consultation.findMany({
      where: batchWhere(batchId),
      include: {
        provider: { select: { code: true, name: true } },
        normalizedDebts: true,
        emailDispatches: {
          include: {
            attachments: true
          },
          orderBy: {
            createdAt: "desc"
          }
        }
      },
      orderBy: {
        createdAt: "asc"
      }
    });

    const accounts = await prisma.clientProviderAccount.findMany({
      where: {
        status: "ACTIVE",
        provider: {
          status: "ACTIVE"
        },
        client: {
          status: "ACTIVE"
        }
      },
      include: {
        provider: { select: { code: true, name: true } },
        client: {
          include: {
            contacts: {
              where: {
                isActive: true
              },
              orderBy: [
                { isPrimary: "desc" },
                { isBilling: "desc" },
                { createdAt: "asc" }
              ]
            }
          }
        }
      }
    });

    const consultationByProviderRegistration = new Map();
    for (const consultation of consultations) {
      const key = `${consultation.providerId}:${normalizeRegistration(consultation.municipalRegistration)}`;
      if (!consultationByProviderRegistration.has(key)) {
        consultationByProviderRegistration.set(key, consultation);
      }
    }

    const classification = buildClientClassification({
      accounts,
      consultationsByKey: consultationByProviderRegistration,
      summary
    });

    const queuesClean = queues.every((queue) => {
      if (queue.queue === "consultations-dlq") {
        return true;
      }
      return queue.waiting === 0 && queue.active === 0;
    });
    const residualQueues = queues.filter((queue) =>
      queue.queue !== "consultations-dlq" && (queue.waiting > 0 || queue.active > 0)
    );
    const noRealSends = String(process.env.EMAIL_TEST_MODE ?? "").toLowerCase() === "true"
      && String(process.env.EMAIL_ALLOW_REAL_RECIPIENTS ?? "").toLowerCase() === "false"
      && Number(summary.totalEmailsSent ?? 0) === 0;
    const batchFinalized = Boolean(completion?.status && summary?.finishedAt);
    const summaryExists = fs.existsSync(summaryPath);
    const successOperational = classification.counts.total > 0
      ? classification.counts.aptos / classification.counts.total
      : 0;
    const apt = batchFinalized
      && summaryExists
      && queuesClean
      && noRealSends
      && successOperational >= 0.6;

    const report = {
      generatedAt: new Date().toISOString(),
      dateKey: DATE_KEY,
      batchId,
      productionStatus: apt ? "APTO PARA PRODUCAO CONTROLADA" : "NAO APTO PARA PRODUCAO CONTROLADA",
      criteria: {
        batchFinalized,
        summaryExists,
        queuesClean,
        noResidualQueuedOrProcessing: residualQueues.length === 0,
        noRealSends,
        successOperational,
        minimumOperationalSuccessMet: successOperational >= 0.6
      },
      env: {
        EMAIL_TEST_MODE: process.env.EMAIL_TEST_MODE ?? null,
        EMAIL_ALLOW_REAL_RECIPIENTS: process.env.EMAIL_ALLOW_REAL_RECIPIENTS ?? null,
        DAILY_BATCH_DRY_RUN: process.env.DAILY_BATCH_DRY_RUN ?? null
      },
      clients: {
        total: classification.counts.total,
        aptos: classification.counts.aptos,
        instaveis: classification.counts.instaveis,
        bloqueados: classification.counts.bloqueados
      },
      providers: buildProviderSummary(summary),
      queues: {
        clean: queuesClean,
        residual: residualQueues,
        all: queues,
        historicalDlq: (latestDlq?.historicalTotal ?? 0) > 0,
        currentRunDlq: latestDlq?.currentBatchTotal ?? latestDlq?.fromCurrentRun ?? 0,
        historicalDlqTotal: latestDlq?.historicalTotal ?? latestDlq?.fromOtherRuns ?? 0
      },
      batch: {
        finalized: batchFinalized,
        summaryConsistent: summary.status === "COMPLETED" || summary.status === "COMPLETED_WITH_FAILURES",
        status: summary.status,
        batchClosedWithNonTerminalConsultations: Boolean(summary.batchClosedWithNonTerminalConsultations),
        nonTerminalCountBeforeNormalization: Number(summary.nonTerminalCount ?? 0)
      },
      email: {
        safe: noRealSends,
        realSendOccurred: !noRealSends,
        totalEmailsSent: Number(summary.totalEmailsSent ?? 0),
        totalSimulatedDispatches: Number(summary.totalSimulatedDispatches ?? 0)
      },
      diagnostics: {
        reportPath: summaryPath,
        historicalDlq: (latestDlq?.historicalTotal ?? latestDlq?.fromOtherRuns ?? 0) > 0,
        providerFatalCities: Object.values(summary.cities ?? {}).flatMap((city) => city?.errors ?? []).filter((item) => item.providerUnavailable === true)
      }
    };

    const markdown = renderMarkdown(report, classification.rows);

    writeJson(STORAGE_REPORT_PATH, report);
    writeJson(CLIENTS_PATH, classification.rows);
    writeText(MARKDOWN_PATH, markdown);

    console.log(JSON.stringify({
      batchId,
      productionStatus: report.productionStatus,
      reportPath: STORAGE_REPORT_PATH,
      clientsPath: CLIENTS_PATH,
      markdownPath: MARKDOWN_PATH
    }, null, 2));
  } finally {
    connection.disconnect();
    await prisma.$disconnect();
  }
}

function buildClientClassification(input) {
  const { accounts, consultationsByKey, summary } = input;
  const blockedBySummary = new Map();
  for (const city of Object.values(summary.cities ?? {})) {
    for (const blocked of city?.blockedClients ?? []) {
      blockedBySummary.set(blocked.clientId, blocked.reason);
    }
  }

  const rows = accounts.map((account) => {
    const city = toCityLabel(account.provider.code);
    const key = `${account.providerId}:${normalizeRegistration(account.municipalRegistration)}`;
    const consultation = consultationsByKey.get(key);
    const summaryBlockedReason = blockedBySummary.get(account.clientId) ?? null;

    if (!consultation) {
      const blockedReason = inferBlockedReason(account, summaryBlockedReason);
      return {
        cidade: city,
        cliente: account.client.name,
        motivo: blockedReason,
        classificacao: "BLOCKED",
        status: "BLOCKED"
      };
    }

    const dispatch = consultation.emailDispatches[0] ?? null;
    const hasDebts = consultation.normalizedDebts.length > 0;
    const hasPdf = Boolean(dispatch?.attachments?.some((item) => item.mimeType === "application/pdf"));
    const simulatedSend =
      String(dispatch?.status ?? "") === "DRY_RUN"
      || String(dispatch?.metadata?.simulationMode ?? "") === "true"
      || String(dispatch?.metadata?.dryRun ?? "") === "true"
      || consultation.emailDispatches.length > 0
      || hasPdf;
    const errorReason = consultation.errorMessage ?? summaryBlockedReason ?? "CONSULTATION_NOT_READY";

    if (
      ["SUCCESS", "PARTIAL_SUCCESS"].includes(String(consultation.status))
      && hasDebts
      && hasPdf
      && simulatedSend
    ) {
      return {
        cidade: city,
        cliente: account.client.name,
        motivo: "CONSULTA_DEBITOS_PDF_ENVIO_SIMULADO_OK",
        classificacao: "READY_FOR_PRODUCTION",
        status: "READY_FOR_PRODUCTION"
      };
    }

    if (
      String(consultation.status) === "BLOCKED"
      || /INVALID|DUPLIC|BLOCKED_|INDISPONIVEL|UNAVAILABLE|REGISTRATION_MISSING|RECIPIENT_INVALID/i.test(errorReason)
    ) {
      return {
        cidade: city,
        cliente: account.client.name,
        motivo: errorReason,
        classificacao: "BLOCKED",
        status: "BLOCKED"
      };
    }

    return {
      cidade: city,
      cliente: account.client.name,
      motivo: errorReason,
      classificacao: "REQUIRES_REVIEW",
      status: "REQUIRES_REVIEW"
    };
  });

  return {
    rows,
    counts: {
      total: rows.length,
      aptos: rows.filter((item) => item.status === "READY_FOR_PRODUCTION").length,
      instaveis: rows.filter((item) => item.status === "REQUIRES_REVIEW").length,
      bloqueados: rows.filter((item) => item.status === "BLOCKED").length
    }
  };
}

function inferBlockedReason(account, fallback) {
  const registration = normalizeRegistration(account.municipalRegistration);
  const contacts = account.client.contacts ?? [];
  const hasValidContact = contacts.some((item) => item.isActive && /.+@.+\..+/.test(String(item.email ?? "").trim()));

  if (!registration) return "BLOCKED_PROVIDER_REGISTRATION_MISSING";
  if (!hasValidContact) return "BLOCKED_EMAIL_RECIPIENT_INVALID";
  if (account.client.processingBlocked) return account.client.processingBlockedReason || "BLOCKED_CLIENT_OPERATIONAL_POLICY";
  return fallback || "BLOCKED_NOT_SELECTED_IN_FINAL_BATCH";
}

async function inspectQueues(connection) {
  const queueNames = [
    process.env.DAILY_BATCH_QUEUE_NAME ?? "daily-tax-batch",
    "consultations",
    "consultations-dlq",
    process.env.EMAIL_DISPATCH_QUEUE_NAME ?? "email-dispatch"
  ];

  const results = [];
  for (const queueName of queueNames) {
    const queue = new Queue(queueName, { connection });
    try {
      const counts = await queue.getJobCounts("waiting", "active", "completed", "failed", "delayed");
      results.push({
        queue: queueName,
        waiting: counts.waiting ?? 0,
        active: counts.active ?? 0,
        completed: counts.completed ?? 0,
        failed: counts.failed ?? 0,
        delayed: counts.delayed ?? 0
      });
    } finally {
      await queue.close();
    }
  }
  return results;
}

function buildProviderSummary(summary) {
  const appeared = summary.cities?.APARECIDA_DE_GOIANIA;
  const goiania = summary.cities?.GOIANIA;
  return {
    Aparecida: {
      sucesso: computeProviderSuccess(appeared),
      falha: Number(appeared?.stats?.failed ?? 0),
      disponibilidade: appeared?.errors?.some((item) => item.providerUnavailable === true) ? "INDISPONIVEL" : "DISPONIVEL"
    },
    Goiania: {
      sucesso: computeProviderSuccess(goiania),
      falha: Number(goiania?.stats?.failed ?? 0),
      disponibilidade: goiania?.errors?.some((item) => item.providerUnavailable === true) ? "INDISPONIVEL" : "DISPONIVEL"
    }
  };
}

function computeProviderSuccess(city) {
  const completed = Number(city?.stats?.completed ?? 0);
  const failed = Number(city?.stats?.failed ?? 0);
  return Math.max(0, completed - failed);
}

function batchWhere(batchId) {
  return {
    OR: [
      { metadata: { path: ["batchId"], equals: batchId } },
      { metadata: { path: ["dailyBatch", "batchId"], equals: batchId } }
    ]
  };
}

function normalizeRegistration(value) {
  const digits = String(value ?? "").replace(/\D/g, "");
  return digits || String(value ?? "").trim().toLowerCase();
}

function toCityLabel(providerCode) {
  return providerCode === "aparecida" ? "Aparecida de Goiania" : "Goiania";
}

function renderMarkdown(report, clientRows) {
  return [
    "# RELATORIO FINAL PRODUCAO CONTROLADA",
    "",
    `Conclusao: \`${report.productionStatus}\``,
    "",
    "## Producao",
    "",
    `- status: ${report.productionStatus}`,
    "",
    "## Clientes",
    "",
    `- total: ${report.clients.total}`,
    `- aptos: ${report.clients.aptos}`,
    `- instaveis: ${report.clients.instaveis}`,
    `- bloqueados: ${report.clients.bloqueados}`,
    "",
    "## Providers",
    "",
    `- Aparecida: sucesso=${report.providers.Aparecida.sucesso} falha=${report.providers.Aparecida.falha} disponibilidade=${report.providers.Aparecida.disponibilidade}`,
    `- Goiania: sucesso=${report.providers.Goiania.sucesso} falha=${report.providers.Goiania.falha} disponibilidade=${report.providers.Goiania.disponibilidade}`,
    "",
    "## Filas",
    "",
    `- limpas: ${report.queues.clean ? "sim" : "nao"}`,
    `- residual: ${report.queues.residual.length ? JSON.stringify(report.queues.residual) : "nao"}`,
    `- historicalDlq: ${report.queues.historicalDlq ? "sim" : "nao"}`,
    `- currentRunDlq: ${report.queues.currentRunDlq}`,
    `- historicalDlqTotal: ${report.queues.historicalDlqTotal}`,
    "",
    "## Batch",
    "",
    `- finalizou: ${report.batch.finalized ? "sim" : "nao"}`,
    `- summary consistente: ${report.batch.summaryConsistent ? "sim" : "nao"}`,
    `- status: ${report.batch.status}`,
    `- nao terminais antes da normalizacao: ${report.batch.nonTerminalCountBeforeNormalization}`,
    "",
    "## E-mail",
    "",
    `- seguro: ${report.email.safe ? "sim" : "nao"}`,
    `- envio real ocorreu: ${report.email.realSendOccurred ? "sim" : "nao"}`,
    `- envios simulados: ${report.email.totalSimulatedDispatches}`,
    "",
    "## Classificacao",
    "",
    ...clientRows.map((item) => `- ${item.cidade} | ${item.cliente} | ${item.classificacao} | ${item.motivo}`),
    "",
    "## Conclusao",
    "",
    report.productionStatus
  ].join("\n");
}

function readJsonSafe(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

function writeJson(filePath, payload) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
}

function writeText(filePath, payload) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${payload}\n`, "utf8");
}

function loadProjectEnv() {
  for (const envPath of [
    path.resolve(process.cwd(), ".env"),
    path.resolve(process.cwd(), ".env.local")
  ]) {
    if (!fs.existsSync(envPath)) {
      continue;
    }
    const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) {
        continue;
      }
      const index = trimmed.indexOf("=");
      if (index <= 0) {
        continue;
      }
      const key = trimmed.slice(0, index).trim();
      if (!key || Object.prototype.hasOwnProperty.call(process.env, key)) {
        continue;
      }
      process.env[key] = trimmed.slice(index + 1).trim().replace(/^['"]|['"]$/g, "");
    }
  }
}

function resolveModule(name) {
  try {
    return require.resolve(name);
  } catch {
    const candidates = [
      path.resolve(process.cwd(), "node_modules", name),
      path.resolve(process.cwd(), "apps", "fiscal-worker", "node_modules", name)
    ];
    for (const candidate of candidates) {
      try {
        return require.resolve(candidate);
      } catch {
        continue;
      }
    }
    throw new Error(`Cannot resolve module ${name}`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
