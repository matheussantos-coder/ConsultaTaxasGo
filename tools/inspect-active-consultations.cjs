const { mkdirSync, writeFileSync } = require("node:fs");
const path = require("node:path");
const { PrismaClient } = require("@prisma/client");

loadEnvFile(path.resolve(process.cwd(), ".env"));

const BATCH_ID = process.argv[2];
const DATE_KEY = process.argv[3] || "2026-06-28";

if (!BATCH_ID) {
  console.error("usage: node tools/inspect-active-consultations.cjs <batchId> [dateKey]");
  process.exit(1);
}

const ACTIVE_STATUSES = ["QUEUED", "PROCESSING", "RETRYING", "WAITING_FOR_MANUAL_CAPTCHA"];

async function main() {
  const prisma = new PrismaClient();

  try {
    const consultations = await prisma.consultation.findMany({
      where: {
        OR: [
          { metadata: { path: ["batchId"], equals: BATCH_ID } },
          { metadata: { path: ["dailyBatch", "batchId"], equals: BATCH_ID } }
        ],
        status: { in: ACTIVE_STATUSES }
      },
      orderBy: [
        { startedAt: "asc" },
        { createdAt: "asc" }
      ],
      select: {
        id: true,
        municipalRegistration: true,
        status: true,
        startedAt: true,
        createdAt: true,
        updatedAt: true,
        assignedWorkerId: true,
        lockExpiresAt: true,
        lastHeartbeatAt: true,
        timeoutAt: true,
        errorMessage: true,
        metadata: true,
        provider: {
          select: {
            code: true
          }
        },
        executionEvents: {
          orderBy: { createdAt: "desc" },
          take: 5,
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
          take: 3,
          select: {
            checkpointKey: true,
            stage: true,
            status: true,
            updatedAt: true
          }
        },
        networkTraces: {
          orderBy: { createdAt: "desc" },
          take: 3,
          select: {
            createdAt: true,
            traceType: true,
            requestMethod: true,
            requestUrl: true,
            responseStatus: true,
            responseBodyPreview: true
          }
        }
      }
    });

    const now = Date.now();
    const details = consultations.map((consultation) => {
      const lastExecutionEvent = consultation.executionEvents[0] ?? null;
      const lastCheckpoint = consultation.checkpointStates[0] ?? null;
      const lastNetworkTrace = consultation.networkTraces[0] ?? null;
      const durationMs = consultation.startedAt ? now - consultation.startedAt.getTime() : null;
      const hasLiveLock = Boolean(consultation.lockExpiresAt && consultation.lockExpiresAt.getTime() > now);
      const heartbeatAgeMs = consultation.lastHeartbeatAt ? now - consultation.lastHeartbeatAt.getTime() : null;
      const diagnosis = classifyDiagnosis({
        status: consultation.status,
        lastExecutionEvent,
        lastCheckpoint,
        lastNetworkTrace,
        errorMessage: consultation.errorMessage
      });

      return {
        consultationId: consultation.id,
        providerCode: consultation.provider.code,
        municipalRegistrationMasked: maskRegistration(consultation.municipalRegistration),
        status: consultation.status,
        createdAt: consultation.createdAt.toISOString(),
        startedAt: consultation.startedAt?.toISOString() ?? null,
        updatedAt: consultation.updatedAt.toISOString(),
        durationMs,
        lock: {
          assignedWorkerId: consultation.assignedWorkerId,
          lockExpiresAt: consultation.lockExpiresAt?.toISOString() ?? null,
          hasLiveLock,
          lastHeartbeatAt: consultation.lastHeartbeatAt?.toISOString() ?? null,
          heartbeatAgeMs,
          timeoutAt: consultation.timeoutAt?.toISOString() ?? null
        },
        lastExecutionEvent: lastExecutionEvent
          ? {
              createdAt: lastExecutionEvent.createdAt.toISOString(),
              type: lastExecutionEvent.type,
              level: lastExecutionEvent.level,
              message: lastExecutionEvent.message
            }
          : null,
        lastCheckpoint: lastCheckpoint
          ? {
              checkpointKey: lastCheckpoint.checkpointKey,
              stage: lastCheckpoint.stage,
              status: lastCheckpoint.status,
              updatedAt: lastCheckpoint.updatedAt.toISOString()
            }
          : null,
        lastNetworkTrace: lastNetworkTrace
          ? {
              createdAt: lastNetworkTrace.createdAt.toISOString(),
              traceType: lastNetworkTrace.traceType,
              requestMethod: lastNetworkTrace.requestMethod,
              requestUrl: shortenUrl(lastNetworkTrace.requestUrl),
              responseStatus: lastNetworkTrace.responseStatus,
              responseBodyPreview: String(lastNetworkTrace.responseBodyPreview ?? "").slice(0, 200)
            }
          : null,
        diagnosis
      };
    });

    const report = {
      generatedAt: new Date().toISOString(),
      batchId: BATCH_ID,
      dateKey: DATE_KEY,
      totalActiveConsultations: details.length,
      byProvider: summarizeByProvider(details),
      consultations: details
    };

    const outDir = path.resolve(process.cwd(), "storage", "reports", "daily", DATE_KEY, BATCH_ID);
    mkdirSync(outDir, { recursive: true });
    const outPath = path.join(outDir, "active-consultations-analysis.json");
    writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");

    console.log(JSON.stringify({
      outPath,
      batchId: BATCH_ID,
      totalActiveConsultations: details.length,
      byProvider: report.byProvider
    }, null, 2));
  } finally {
    await prisma.$disconnect();
  }
}

function classifyDiagnosis(input) {
  const eventMessage = String(input.lastExecutionEvent?.message ?? "").toLowerCase();
  const checkpointStage = String(input.lastCheckpoint?.stage ?? "").toLowerCase();
  const traceUrl = String(input.lastNetworkTrace?.requestUrl ?? "").toLowerCase();
  const errorMessage = String(input.errorMessage ?? "").toLowerCase();
  const text = [eventMessage, checkpointStage, traceUrl, errorMessage].join(" ");

  return {
    awaitingExclusiveWindow: text.includes("janela de concorrencia") || text.includes("execution window"),
    awaitingResponseAfterSubmit: text.includes("waitforevent") || text.includes("response") || checkpointStage.includes("submit"),
    browserContextLikelyActive: Boolean(input.status === "PROCESSING" || input.status === "WAITING_FOR_MANUAL_CAPTCHA"),
    probableCause: inferProbableCause(text)
  };
}

function inferProbableCause(text) {
  if (text.includes("janela de concorrencia") || text.includes("execution window")) {
    return "exclusive-window-wait";
  }
  if (text.includes("waitforevent") || text.includes("response")) {
    return "post-submit-response-wait";
  }
  if (text.includes("captcha")) {
    return "captcha";
  }
  if (text.includes("selector")) {
    return "selector-not-found";
  }
  if (text.includes("dns") || text.includes("err_name_not_resolved")) {
    return "dns";
  }
  if (text.includes("pdf") || text.includes("guia")) {
    return "post-pdf";
  }
  return "in-progress";
}

function summarizeByProvider(items) {
  return items.reduce((acc, item) => {
    const current = acc[item.providerCode] ?? {
      providerCode: item.providerCode,
      total: 0,
      statuses: {},
      probableCauses: {}
    };
    current.total += 1;
    current.statuses[item.status] = (current.statuses[item.status] ?? 0) + 1;
    const cause = item.diagnosis.probableCause;
    current.probableCauses[cause] = (current.probableCauses[cause] ?? 0) + 1;
    acc[item.providerCode] = current;
    return acc;
  }, {});
}

function maskRegistration(value) {
  const digits = String(value ?? "").replace(/\D/g, "");
  if (!digits) return null;
  if (digits.length <= 4) return digits;
  return `${digits.slice(0, 2)}***${digits.slice(-2)}`;
}

function shortenUrl(value) {
  return String(value ?? "").slice(0, 200);
}

function loadEnvFile(filePath) {
  try {
    if (typeof process.loadEnvFile === "function") {
      process.loadEnvFile(filePath);
    }
  } catch {}
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
