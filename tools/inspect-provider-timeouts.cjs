const { mkdirSync, writeFileSync } = require("node:fs");
const path = require("node:path");
const { PrismaClient } = require("@prisma/client");

const BATCH_ID = process.argv[2] || "2026-06-27-b08ac909";
const DATE_KEY = process.argv[3] || "2026-06-27";

async function main() {
  const prisma = new PrismaClient();

  try {
    const consultations = await prisma.consultation.findMany({
      where: {
        OR: [
          { metadata: { path: ["batchId"], equals: BATCH_ID } },
          { metadata: { path: ["dailyBatch", "batchId"], equals: BATCH_ID } }
        ],
        status: {
          in: ["TIMEOUT", "FAILED"]
        }
      },
      select: {
        id: true,
        municipalRegistration: true,
        status: true,
        startedAt: true,
        completedAt: true,
        failedAt: true,
        errorMessage: true,
        metadata: true,
        provider: {
          select: {
            code: true
          }
        },
        executionEvents: {
          orderBy: { createdAt: "desc" },
          take: 10,
          select: {
            createdAt: true,
            type: true,
            level: true,
            message: true,
            metadata: true
          }
        },
        checkpointStates: {
          orderBy: { updatedAt: "desc" },
          take: 1,
          select: {
            checkpointKey: true,
            stage: true,
            status: true,
            updatedAt: true
          }
        },
        networkTraces: {
          orderBy: { createdAt: "desc" },
          take: 5,
          select: {
            createdAt: true,
            traceType: true,
            requestUrl: true,
            requestMethod: true,
            responseStatus: true,
            responseBodyPreview: true,
            metadata: true
          }
        }
      }
    });

    const detailed = consultations.map((consultation) => {
      const finishedAt = consultation.failedAt ?? consultation.completedAt ?? null;
      const durationMs =
        consultation.startedAt && finishedAt
          ? finishedAt.getTime() - consultation.startedAt.getTime()
          : null;
      const lastCheckpoint = consultation.checkpointStates[0] ?? null;
      const probableCause = classifyProbableCause({
        errorMessage: consultation.errorMessage,
        events: consultation.executionEvents,
        lastCheckpoint,
        networkTraces: consultation.networkTraces
      });

      return {
        consultationId: consultation.id,
        providerCode: consultation.provider.code,
        municipalRegistrationMasked: maskRegistration(consultation.municipalRegistration),
        finalStatus: consultation.status,
        startedAt: consultation.startedAt?.toISOString() ?? null,
        finishedAt: finishedAt?.toISOString() ?? null,
        durationMs,
        errorCode: deriveErrorCode(consultation.errorMessage),
        errorMessage: consultation.errorMessage,
        lastCheckpoint: lastCheckpoint
          ? {
              checkpointKey: lastCheckpoint.checkpointKey,
              stage: lastCheckpoint.stage,
              status: lastCheckpoint.status,
              updatedAt: lastCheckpoint.updatedAt.toISOString()
            }
          : null,
        last10ExecutionEvents: consultation.executionEvents
          .slice()
          .reverse()
          .map((event) => ({
            createdAt: event.createdAt.toISOString(),
            type: event.type,
            level: event.level,
            message: event.message
          })),
        lastNetworkTraces: consultation.networkTraces
          .slice()
          .reverse()
          .map((trace) => ({
            createdAt: trace.createdAt.toISOString(),
            traceType: trace.traceType,
            requestMethod: trace.requestMethod,
            requestUrl: shortenUrl(trace.requestUrl),
            responseStatus: trace.responseStatus,
            responseBodyPreview: String(trace.responseBodyPreview ?? "").slice(0, 200)
          })),
        probableCause
      };
    });

    const byProvider = detailed.reduce((acc, item) => {
      const provider = acc[item.providerCode] ?? {
        providerCode: item.providerCode,
        total: 0,
        causes: {},
        consultations: []
      };
      provider.total += 1;
      provider.causes[item.probableCause] = (provider.causes[item.probableCause] ?? 0) + 1;
      provider.consultations.push(item);
      acc[item.providerCode] = provider;
      return acc;
    }, {});

    const summary = {
      generatedAt: new Date().toISOString(),
      batchId: BATCH_ID,
      dateKey: DATE_KEY,
      totalConsultations: detailed.length,
      providers: Object.values(byProvider)
    };

    const outDir = path.resolve(process.cwd(), "storage", "reports", "daily", DATE_KEY, BATCH_ID);
    mkdirSync(outDir, { recursive: true });
    const outPath = path.join(outDir, "provider-timeouts-analysis.json");
    writeFileSync(outPath, `${JSON.stringify(summary, null, 2)}\n`, "utf8");

    console.log(JSON.stringify({
      outPath,
      batchId: BATCH_ID,
      totalConsultations: detailed.length,
      providers: summary.providers.map((provider) => ({
        providerCode: provider.providerCode,
        total: provider.total,
        causes: provider.causes
      }))
    }, null, 2));
  } finally {
    await prisma.$disconnect();
  }
}

function classifyProbableCause(input) {
  const errorText = String(input.errorMessage ?? "").toLowerCase();
  const text = [
    input.errorMessage,
    input.lastCheckpoint?.stage,
    ...input.events.map((event) => event.message),
    ...input.networkTraces.map((trace) => trace.requestUrl),
    ...input.networkTraces.map((trace) => trace.responseBodyPreview)
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();

  if (errorText.includes("janela de concorrencia")) return "timeout antes do submit";
  if (errorText.includes("waitforevent") && errorText.includes("response")) return "timeout após submit";
  if (errorText.includes("err_name_not_resolved")) return "portal sem resposta";
  if (errorText.includes("execution timed out after 240000ms")) return "pdf/guia";
  if (text.includes("captcha")) return "captcha";
  if (text.includes("selector")) return "seletor não encontrado";
  if (text.includes("target page, context or browser has been closed") || text.includes("browser has been closed")) {
    return "browser/context crash";
  }
  if (text.includes("lock")) return "lock expirado";
  if (text.includes("pdf") || text.includes("duam")) return "pdf/guia";
  if (text.includes("after-submit") || text.includes("consultation_submit") || text.includes("emission") || text.includes("portal_mapping_updated")) {
    return "timeout após submit";
  }
  if (text.includes("before-submit") || text.includes("landing") || text.includes("debts_screen")) {
    return "timeout antes do submit";
  }
  if (text.includes("portal") || text.includes("iframe") || text.includes("sem resposta")) {
    return "portal sem resposta";
  }
  if (text.includes("execution timed out")) {
    return "erro desconhecido";
  }
  return "erro desconhecido";
}

function deriveErrorCode(message) {
  const text = String(message ?? "");
  if (text.includes("Execution timed out after")) return "EXECUTION_TIMEOUT";
  if (text.includes("STALE_NON_TERMINAL")) return "STALE_NON_TERMINAL";
  return null;
}

function maskRegistration(value) {
  const digits = String(value ?? "").replace(/\D/g, "");
  if (!digits) return null;
  if (digits.length <= 4) return digits;
  return `${digits.slice(0, 2)}***${digits.slice(-2)}`;
}

function shortenUrl(value) {
  return String(value ?? "").slice(0, 160);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
