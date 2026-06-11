const fs = require("node:fs/promises");
const fsSync = require("node:fs");
const path = require("node:path");
const { createRequire } = require("node:module");
const { randomUUID, createHash } = require("node:crypto");

const requireFromWorker = createRequire(path.resolve(process.cwd(), "apps", "fiscal-worker", "package.json"));
requireFromWorker("reflect-metadata");

const REGISTRATION = "5211476";
const EXPECTED_NAME = "ASET ENGENHARIA LTDA";
const ABSOLUTE_DATE = "2026-06-01";
const OUTPUT_DIR = path.resolve(process.cwd(), "storage", "phase17-provider-live");
const SUMMARY_PATH = path.join(OUTPUT_DIR, "summary.json");
const ERROR_SUMMARY_PATH = path.join(OUTPUT_DIR, "error-summary.json");
const KNOWN_DUAM_KEY = "0000000521147620260602211920260030";
const HOST_DATABASE_URL = process.env.FASE17_DATABASE_URL || process.env.HOST_DATABASE_URL || process.env.DATABASE_URL || "";
const HOST_REDIS_URL = process.env.FASE17_REDIS_URL || process.env.HOST_REDIS_URL || process.env.REDIS_URL || "";

async function main() {
  loadDotEnv(path.resolve(process.cwd(), ".env"));
  normalizeHostRuntimeEnv();

  await fs.rm(OUTPUT_DIR, { recursive: true, force: true });
  await fs.mkdir(OUTPUT_DIR, { recursive: true });

  const { NestFactory } = requireFromWorker("@nestjs/core");
  const { PayloadType } = requireFromWorker("@prisma/client");
  const { WorkerModule } = require("../apps/fiscal-worker/dist/worker.module.js");
  const { PrismaService } = require("../apps/fiscal-worker/dist/services/prisma.service.js");
  const { ConsultationExecutionService } = require("../apps/fiscal-worker/dist/services/execution/consultation-execution.service.js");
  const { RawPayloadPersistenceService } = require("../apps/fiscal-worker/dist/services/persistence/raw-payload-persistence.service.js");

  let app;
  let consultationId = null;

  try {
    app = await NestFactory.createApplicationContext(WorkerModule, { logger: false });

    const prisma = app.get(PrismaService);
    const executor = app.get(ConsultationExecutionService);
    const rawPayloadPersistence = app.get(RawPayloadPersistenceService);

    const seeded = await ensureSeedData(prisma);
    const requestPayload = {
      municipalRegistration: REGISTRATION,
      providerCode: "goiania",
      expectedName: EXPECTED_NAME,
      absoluteDate: ABSOLUTE_DATE,
      metadata: {
        goianiaFlowMode: "portaltributos",
        expectedName: EXPECTED_NAME,
        allowFinalEmission: true,
        allowRealPdfCapture: false,
        safeReconMode: true,
        safePdfMode: true,
        goianiaDueDateMode: "real_execution",
        allowLocalDueDateFallback: false
      }
    };

    const consultation = await prisma.consultation.create({
      data: {
        tenantId: seeded.tenant.id,
        workspaceId: seeded.workspace.id,
        taxpayerId: seeded.taxpayer.id,
        providerId: seeded.provider.id,
        correlationId: `phase17-${randomUUID()}`,
        municipalRegistration: REGISTRATION,
        metadata: requestPayload.metadata
      }
    });
    consultationId = consultation.id;

    await rawPayloadPersistence.persist({
      consultationId: consultation.id,
      tenantId: consultation.tenantId,
      providerId: consultation.providerId,
      payloadType: PayloadType.REQUEST,
      payloadJson: requestPayload
    });

    await executor.execute(consultation.id);

    const hydrated = await prisma.consultation.findUniqueOrThrow({
      where: { id: consultation.id },
      include: {
        provider: true,
        normalizedDebts: { orderBy: { createdAt: "asc" } },
        rawPayloads: { orderBy: { createdAt: "asc" } },
        executionEvents: { orderBy: { createdAt: "asc" } },
        evidences: { orderBy: { createdAt: "asc" } },
        pdfInterceptions: { orderBy: { createdAt: "asc" } },
        protocolSteps: { orderBy: { createdAt: "asc" } }
      }
    });

    const summary = await buildSummary(hydrated);
    await fs.writeFile(SUMMARY_PATH, JSON.stringify(summary, null, 2), "utf8");
    console.log(JSON.stringify(summary, null, 2));

    if (!["SUCCESS", "PARTIAL_SUCCESS"].includes(hydrated.status)) {
      throw new Error(`Live test official provider ended with status ${hydrated.status}`);
    }
  } catch (error) {
    const failure = {
      executedAt: new Date().toISOString(),
      absoluteDate: ABSOLUTE_DATE,
      consultationId,
      message: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : null
    };
    await fs.writeFile(ERROR_SUMMARY_PATH, JSON.stringify(failure, null, 2), "utf8").catch(() => undefined);
    throw error;
  } finally {
    if (app) {
      await app.close().catch(() => undefined);
    }
  }
}

async function ensureSeedData(prisma) {
  const tenant = await prisma.tenant.upsert({
    where: { slug: "phase17-live" },
    update: { name: "Phase 17 Live" },
    create: {
      slug: "phase17-live",
      name: "Phase 17 Live"
    }
  });

  const workspace = await prisma.workspace.upsert({
    where: {
      tenantId_slug: {
        tenantId: tenant.id,
        slug: "phase17-live"
      }
    },
    update: { name: "Phase 17 Live" },
    create: {
      tenantId: tenant.id,
      slug: "phase17-live",
      name: "Phase 17 Live"
    }
  });

  const provider = await prisma.provider.upsert({
    where: { code: "goiania" },
    update: { name: "Prefeitura de Goiania" },
    create: {
      code: "goiania",
      name: "Prefeitura de Goiania"
    }
  });

  const taxpayer = await prisma.taxpayer.upsert({
    where: {
      tenantId_document_documentType: {
        tenantId: tenant.id,
        document: REGISTRATION,
        documentType: "MUNICIPAL_REGISTRATION"
      }
    },
    update: { name: EXPECTED_NAME },
    create: {
      tenantId: tenant.id,
      document: REGISTRATION,
      documentType: "MUNICIPAL_REGISTRATION",
      name: EXPECTED_NAME
    }
  });

  return { tenant, workspace, provider, taxpayer };
}

async function buildSummary(consultation) {
  const metadata = toObject(consultation.metadata);
  const ownerName = String(metadata.portalTributosContributorName ?? "").trim();
  const finalDuamEvidence = consultation.evidences.find((evidence) =>
    ["HTML_DUAM_CAPTURED", "PDF_CAPTURED"].includes(evidence.evidenceType)
  ) || null;
  const finalDuamCopyPath = await copyEvidenceIfPresent(finalDuamEvidence, finalDuamEvidence?.mimeType?.includes("pdf")
    ? "duam.pdf"
    : "duam.html");
  const debtsPageEvidence = consultation.evidences.find((evidence) => evidence.evidenceType === "HTML_DEBTS_PAGE") || null;
  const debtsPageCopyPath = await copyEvidenceIfPresent(debtsPageEvidence, "debts-page.html");
  const screenshotEvidence = consultation.evidences.find((evidence) => evidence.evidenceType === "SCREENSHOT_PDF") || null;
  const screenshotCopyPath = await copyEvidenceIfPresent(screenshotEvidence, "duam-final.png");
  const requestPayload = consultation.rawPayloads.find((payload) => payload.payloadType === "REQUEST") || null;
  const responsePayload = consultation.rawPayloads.find((payload) => payload.payloadType === "RESPONSE") || null;
  const selectedDate = String(metadata.selectedDueDate ?? "");
  const dueDateIsFuture = isStrictlyFutureDate(selectedDate, ABSOLUTE_DATE);
  const dueDateIsWeekend = isWeekendDate(selectedDate);
  const eventTypes = consultation.executionEvents.map((event) => event.type);
  const protocolStepKeys = consultation.protocolSteps.map((step) => step.stepKey);
  const normalizedDebts = consultation.normalizedDebts.map((debt) => ({
    debtType: debt.debtType,
    debtYear: debt.debtYear,
    debtReference: debt.debtReference,
    principalAmount: formatDecimal(debt.principalAmount),
    penaltyAmount: formatDecimal(debt.penaltyAmount),
    interestAmount: formatDecimal(debt.interestAmount),
    totalAmount: formatDecimal(debt.totalAmount),
    dueDate: debt.dueDate ? debt.dueDate.toISOString() : null,
    metadata: toObject(debt.metadata)
  }));

  return {
    executedAt: new Date().toISOString(),
    absoluteDate: ABSOLUTE_DATE,
    consultationId: consultation.id,
    correlationId: consultation.correlationId,
    adminPath: `/consultas/${consultation.id}`,
    providerCode: consultation.provider.code,
    registration: consultation.municipalRegistration,
    expectedName: EXPECTED_NAME,
    ownerName,
    expectedNameMatched: ownerName.toUpperCase() === EXPECTED_NAME,
    status: consultation.status,
    flow: {
      flowMode: metadata.flowMode ?? metadata.goianiaFlowMode ?? null,
      dueDateSelected: selectedDate,
      dueDateSource: metadata.dueDateSource ?? null,
      dueDateSelectionStrategy: metadata.dueDateSelectionStrategy ?? null,
      dueDateSelectedIsFuture: dueDateIsFuture,
      dueDateSelectedIsWeekend: dueDateIsWeekend,
      extensionLoadedInConsultationContext: Boolean(metadata.extensionLoadedInConsultationContext),
      captchaMode: metadata.captchaMode ?? null,
      captchaProviderPrimary: metadata.captchaProviderPrimary ?? null
    },
    outcomes: {
      listaDebitosReached: protocolStepKeys.includes("debts-screen"),
      debtsDetected: Boolean(metadata.debtsDetected),
      debtsCount: Number(metadata.debtsCount ?? normalizedDebts.length),
      duamKey: metadata.duamKey ?? null,
      duamKeyMatchesKnownRealKey: metadata.duamKey === KNOWN_DUAM_KEY,
      duamFinalArtifactType: metadata.duamFinalArtifactType ?? null,
      duamFinalUrl: metadata.duamFinalUrl ?? null,
      htmlDuamCaptured: eventTypes.includes("HTML_DUAM_CAPTURED"),
      dueDateEventCaptured: eventTypes.includes("PORTALTRIBUTOS_DUE_DATE_SELECTED"),
      debtsEventCaptured: eventTypes.includes("PORTALTRIBUTOS_DEBTS_DETECTED"),
      duamKeyEventCaptured: eventTypes.includes("DUAM_KEY_GENERATED")
    },
    persistence: {
      requestPayloadChecksum: requestPayload?.checksum ?? null,
      responsePayloadChecksum: responsePayload?.checksum ?? null,
      evidenceCount: consultation.evidences.length,
      normalizedDebtsCount: consultation.normalizedDebts.length,
      pdfInterceptionsCount: consultation.pdfInterceptions.length,
      finalDuamEvidence: finalDuamEvidence ? {
        id: finalDuamEvidence.id,
        evidenceType: finalDuamEvidence.evidenceType,
        mimeType: finalDuamEvidence.mimeType,
        checksum: finalDuamEvidence.checksum,
        storagePath: finalDuamEvidence.filePath,
        copiedPath: finalDuamCopyPath
      } : null,
      debtsPageEvidence: debtsPageEvidence ? {
        id: debtsPageEvidence.id,
        evidenceType: debtsPageEvidence.evidenceType,
        checksum: debtsPageEvidence.checksum,
        storagePath: debtsPageEvidence.filePath,
        copiedPath: debtsPageCopyPath
      } : null,
      finalScreenshotEvidence: screenshotEvidence ? {
        id: screenshotEvidence.id,
        evidenceType: screenshotEvidence.evidenceType,
        checksum: screenshotEvidence.checksum,
        storagePath: screenshotEvidence.filePath,
        copiedPath: screenshotCopyPath
      } : null
    },
    payloads: {
      request: toObject(requestPayload?.payloadJson),
      response: toObject(responsePayload?.payloadJson)
    },
    normalizedDebts,
    events: eventTypes,
    protocolStepKeys
  };
}

async function copyEvidenceIfPresent(evidence, targetFileName) {
  if (!evidence?.filePath || !fsSync.existsSync(evidence.filePath)) {
    return null;
  }

  const targetPath = path.join(OUTPUT_DIR, targetFileName);
  await fs.copyFile(evidence.filePath, targetPath);
  return targetPath;
}

function normalizeHostRuntimeEnv() {
  process.env.DATABASE_URL = process.env.FASE17_DATABASE_URL?.trim() || rewriteDockerHostToLocal(
    process.env.DATABASE_URL,
    HOST_DATABASE_URL,
    "@postgres:",
    "@localhost:"
  );
  process.env.REDIS_URL = process.env.FASE17_REDIS_URL?.trim() || rewriteDockerHostToLocal(
    process.env.REDIS_URL,
    HOST_REDIS_URL,
    "redis://redis:",
    "redis://localhost:"
  );
  if (!process.env.DATABASE_URL?.trim()) {
    throw new Error("DATABASE_URL ou FASE17_DATABASE_URL e obrigatoria para o live test da fase 17");
  }
  if (!process.env.REDIS_URL?.trim()) {
    throw new Error("REDIS_URL ou FASE17_REDIS_URL e obrigatoria para o live test da fase 17");
  }
  process.env.GOIANIA_FLOW_MODE = "portaltributos";
  process.env.GOIANIA_CAPTCHA_MODE = "automatic";
  process.env.GOIANIA_ALLOW_REAL_EMISSION = "true";
  process.env.GOIANIA_ALLOW_REAL_PDF_CAPTURE = process.env.GOIANIA_ALLOW_REAL_PDF_CAPTURE || "true";
  process.env.GOIANIA_DUE_DATE_MODE = "real_execution";
  process.env.GOIANIA_ALLOW_LOCAL_DUE_DATE_FALLBACK = "false";
  process.env.CAPTCHA_PROVIDER_PRIMARY = process.env.CAPTCHA_PROVIDER_PRIMARY || "2captcha";
  process.env.CAPTCHA_PROVIDER_FALLBACK = process.env.CAPTCHA_PROVIDER_FALLBACK || "nopecha_extension";
  process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
    || "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
}

function rewriteDockerHostToLocal(value, fallback, dockerMarker, localMarker) {
  const raw = value?.trim();
  if (!raw) {
    return fallback;
  }
  return raw.includes(dockerMarker) ? raw.replace(dockerMarker, localMarker) : raw;
}

function loadDotEnv(filePath) {
  if (!fsSync.existsSync(filePath)) {
    return;
  }

  const lines = fsSync.readFileSync(filePath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }
    const separatorIndex = trimmed.indexOf("=");
    if (separatorIndex === -1) {
      continue;
    }
    const key = trimmed.slice(0, separatorIndex).trim();
    const value = trimmed.slice(separatorIndex + 1).trim();
    if (!(key in process.env)) {
      process.env[key] = value;
    }
  }
}

function toObject(value) {
  return value && typeof value === "object" ? value : {};
}

function formatDecimal(value) {
  if (value == null) {
    return null;
  }
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number") {
    return value.toFixed(2);
  }
  if (typeof value.toString === "function") {
    return value.toString();
  }
  return `${value}`;
}

function isStrictlyFutureDate(dateValue, baseIsoDate) {
  const parsed = parseBrazilianDate(dateValue);
  const base = parseIsoDay(baseIsoDate);
  if (!parsed || !base) {
    return false;
  }
  return parsed.getTime() > base.getTime();
}

function isWeekendDate(dateValue) {
  const parsed = parseBrazilianDate(dateValue);
  if (!parsed) {
    return false;
  }
  const day = parsed.getUTCDay();
  return day === 0 || day === 6;
}

function parseBrazilianDate(value) {
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(value || "").trim());
  if (!match) {
    return null;
  }
  return new Date(Date.UTC(Number(match[3]), Number(match[2]) - 1, Number(match[1])));
}

function parseIsoDay(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || "").trim());
  if (!match) {
    return null;
  }
  return new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
}

main().catch(async (error) => {
  const failureDigest = createHash("sha256")
    .update(String(error instanceof Error ? error.stack || error.message : error))
    .digest("hex");
  console.error(`[phase17-provider-live-test] ${error instanceof Error ? error.stack || error.message : error}`);
  console.error(`[phase17-provider-live-test] failureDigest=${failureDigest}`);
  process.exitCode = 1;
});
