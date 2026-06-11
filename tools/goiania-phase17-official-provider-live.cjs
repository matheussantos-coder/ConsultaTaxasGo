const fs = require("node:fs/promises");
const fsSync = require("node:fs");
const path = require("node:path");
const { randomUUID, createHash } = require("node:crypto");
const { createRequire } = require("node:module");

const requireFromWorker = createRequire(path.resolve(process.cwd(), "apps", "fiscal-worker", "package.json"));
requireFromWorker("reflect-metadata");

const REGISTRATION = "5211476";
const EXPECTED_NAME = "ASET ENGENHARIA LTDA";
const ABSOLUTE_DATE = "2026-06-01";
const KNOWN_DUAM_KEY = "0000000521147620260602211920260030";
const OUTPUT_DIR = path.resolve(process.cwd(), "storage", "phase17-official-provider-live");
const SUMMARY_PATH = path.join(OUTPUT_DIR, "summary.json");

async function main() {
  loadDotEnv(path.resolve(process.cwd(), ".env"));
  normalizeEnv();

  await fs.rm(OUTPUT_DIR, { recursive: true, force: true });
  await fs.mkdir(OUTPUT_DIR, { recursive: true });

  const { NestFactory } = requireFromWorker("@nestjs/core");
  const { Module } = requireFromWorker("@nestjs/common");
  const shared = require("./../packages/shared/dist/index.js");
  const providerPkg = require("./../providers/goiania/dist/index.js");

  const runtime = createRuntimeBridge(shared, OUTPUT_DIR);
  const bindings = [
    providerPkg.PlaywrightBrowserService,
    providerPkg.CaptchaProviderMetricsService,
    providerPkg.CaptchaProviderSelectorService,
    providerPkg.TwoCaptchaProviderService,
    providerPkg.NopechaCaptchaProviderService,
    providerPkg.NopechaExtensionProviderService,
    providerPkg.CaptchaProviderRegistryService,
    providerPkg.CaptchaOrchestratorService,
    providerPkg.GoianiaCaptchaEventsService,
    providerPkg.GoianiaCaptchaModeService,
    providerPkg.GoianiaCaptchaSitekeyService,
    providerPkg.GoianiaCaptchaSolverService,
    providerPkg.GoianiaCaptchaTokenManagerService,
    providerPkg.GoianiaFlowModeService,
    providerPkg.GoianiaManualCaptchaService,
    providerPkg.GoianiaManualCaptchaWaitService,
    providerPkg.GoianiaPageValidator,
    providerPkg.GoianiaNavigationService,
    providerPkg.GoianiaDueDateResolverService,
    providerPkg.GoianiaPortalTributosDueDateService,
    providerPkg.GoianiaPortalTributosDebtService,
    providerPkg.GoianiaDuamKeyService,
    providerPkg.GoianiaScarrEmissionService,
    providerPkg.GoianiaPortalTributosFlowService,
    providerPkg.GoianiaHttpClientPrototypeService,
    providerPkg.GoianiaResponseDiffService,
    providerPkg.GoianiaConsultationExtractor,
    providerPkg.GoianiaConsultationParser,
    providerPkg.GoianiaEvidenceService,
    providerPkg.GoianiaSessionService,
    providerPkg.GoianiaExecutionGateService,
    providerPkg.GoianiaReverseEngineeringService,
    providerPkg.GoianiaProvider,
    {
      provide: shared.PROVIDER_RUNTIME_TOKEN,
      useValue: runtime
    }
  ];

  class Phase17ProviderModule {}
  Module({ providers: bindings })(Phase17ProviderModule);

  const app = await NestFactory.createApplicationContext(Phase17ProviderModule, { logger: false });
  try {
    const provider = app.get(providerPkg.GoianiaProvider);
    const consultationId = `phase17-provider-${randomUUID()}`;
    const result = await provider.executeConsultation({
      consultationId,
      tenantId: "phase17-live",
      workspaceId: "phase17-live",
      providerId: "goiania",
      providerCode: "goiania",
      municipalRegistration: REGISTRATION,
      correlationId: consultationId,
      retryCount: 0,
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
    });

    const summary = {
      executedAt: new Date().toISOString(),
      absoluteDate: ABSOLUTE_DATE,
      consultationId,
      registration: REGISTRATION,
      expectedName: EXPECTED_NAME,
      ownerName: result.responsePayload.ownerName ?? null,
      expectedNameMatched: String(result.responsePayload.ownerName ?? "").trim().toUpperCase() === EXPECTED_NAME,
      status: result.partial ? "PARTIAL_SUCCESS" : "SUCCESS",
      metadata: result.metadata ?? {},
      outcomes: {
        flowMode: result.metadata?.flowMode ?? null,
        selectedDueDate: result.metadata?.selectedDueDate ?? null,
        dueDateSource: result.metadata?.dueDateSource ?? null,
        dueDateSelectedIsFuture: Boolean(result.metadata?.dueDateSelectedIsFuture),
        debtsDetected: Boolean(result.metadata?.debtsDetected),
        debtsCount: Number(result.metadata?.debtsCount ?? result.responsePayload.debts.length),
        duamKey: result.metadata?.duamKey ?? null,
        duamKeyMatchesKnownRealKey: result.metadata?.duamKey === KNOWN_DUAM_KEY,
        duamFinalArtifactType: result.metadata?.duamFinalArtifactType ?? null,
        duamFinalUrl: result.metadata?.duamFinalUrl ?? null,
        extensionLoadedInConsultationContext: Boolean(result.metadata?.extensionLoadedInConsultationContext),
        captchaProviderPrimary: result.metadata?.captchaProviderPrimary ?? null
      },
      debts: result.responsePayload.debts,
      runtime: runtime.summary()
    };

    await fs.writeFile(SUMMARY_PATH, JSON.stringify(summary, null, 2), "utf8");
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    await app.close().catch(() => undefined);
  }
}

function createRuntimeBridge(shared, outputDir) {
  let counter = 0;
  const state = {
    events: [],
    evidences: [],
    protocolSteps: [],
    pdfInterceptions: [],
    traces: [],
    mappings: [],
    replays: [],
    replayResults: [],
    checkpoints: [],
    responseDiffs: [],
    captchaAttempts: [],
    sessions: new Map(),
    metrics: [],
    statusUpdates: []
  };

  const nextId = (prefix) => `${prefix}-${++counter}`;
  const ensureObject = (value) => value && typeof value === "object" ? value : {};

  return {
    async emitEvent(context, input) {
      state.events.push({ id: nextId("event"), context, ...input });
    },
    async persistEvidence(context, input) {
      const fileName = `${Date.now()}-${sanitizeFileName(input.fileName)}`;
      const providerDir = path.join(outputDir, "evidences", context.providerCode);
      await fs.mkdir(providerDir, { recursive: true });
      const filePath = path.join(providerDir, fileName);
      const buffer = typeof input.content === "string" ? Buffer.from(input.content, "utf8") : Buffer.from(input.content);
      const checksum = createHash("sha256").update(buffer).digest("hex");
      await fs.writeFile(filePath, buffer);
      const record = {
        id: nextId("evidence"),
        consultationId: context.consultationId,
        providerCode: context.providerCode,
        evidenceType: input.evidenceType,
        filePath,
        checksum,
        mimeType: input.mimeType,
        metadata: ensureObject(input.metadata),
        createdAt: new Date().toISOString()
      };
      state.evidences.push(record);
      return record;
    },
    async getActiveSession(context) {
      return state.sessions.get(context.providerCode) ?? null;
    },
    async upsertSession(context, input) {
      const record = {
        id: nextId("session"),
        providerCode: context.providerCode,
        sessionStatus: input.status,
        sessionKey: input.sessionKey,
        metadata: ensureObject(input.metadata),
        expiresAt: input.expiresAt ?? null,
        lastUsedAt: new Date().toISOString(),
        invalidatedAt: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      state.sessions.set(context.providerCode, record);
      return record;
    },
    async persistNetworkTrace(context, input) {
      const record = { id: nextId("trace"), consultationId: context.consultationId, providerCode: context.providerCode, ...input, createdAt: new Date().toISOString() };
      state.traces.push(record);
      return record;
    },
    async persistPortalMapping(context, input) {
      const record = { id: nextId("mapping"), consultationId: context.consultationId, providerCode: context.providerCode, ...input, createdAt: new Date().toISOString() };
      state.mappings.push(record);
      return record;
    },
    async persistReplayAttempt(context, input) {
      const record = { id: nextId("replay"), consultationId: context.consultationId, providerCode: context.providerCode, ...input, createdAt: new Date().toISOString() };
      state.replays.push(record);
      return record;
    },
    async persistReplayResult(context, input) {
      const record = { id: nextId("replay-result"), consultationId: context.consultationId, providerCode: context.providerCode, ...input, createdAt: new Date().toISOString() };
      state.replayResults.push(record);
      return record;
    },
    async upsertCheckpointState(context, input) {
      const record = {
        id: nextId("checkpoint"),
        consultationId: context.consultationId,
        providerCode: context.providerCode,
        checkpointKey: input.checkpointKey,
        stage: input.stage,
        status: input.status,
        payload: ensureObject(input.payload),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        releasedAt: null
      };
      state.checkpoints.push(record);
      return record;
    },
    async persistPdfInterception(context, input) {
      const record = { id: nextId("pdf"), consultationId: context.consultationId, providerCode: context.providerCode, ...input, createdAt: new Date().toISOString() };
      state.pdfInterceptions.push(record);
      return record;
    },
    async persistResponseDiff(context, input) {
      const record = { id: nextId("diff"), consultationId: context.consultationId, providerCode: context.providerCode, ...input, createdAt: new Date().toISOString() };
      state.responseDiffs.push(record);
      return record;
    },
    async persistProtocolStep(context, input) {
      const record = { id: nextId("protocol"), consultationId: context.consultationId, providerCode: context.providerCode, ...input, createdAt: new Date().toISOString() };
      state.protocolSteps.push(record);
      return record;
    },
    async updateConsultationStatus(context, input) {
      state.statusUpdates.push({ id: nextId("status"), consultationId: context.consultationId, ...input, createdAt: new Date().toISOString() });
    },
    async persistCaptchaSolverAttempt(context, input) {
      const record = { id: nextId("captcha"), consultationId: context.consultationId, providerCode: context.providerCode, ...input, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
      state.captchaAttempts.push(record);
      return record;
    },
    async invalidateSession(context, sessionId, reason) {
      const session = state.sessions.get(context.providerCode);
      if (session && session.id === sessionId) {
        session.invalidatedAt = new Date().toISOString();
        session.metadata = { ...(session.metadata ?? {}), invalidationReason: reason };
      }
    },
    async acquireScopedLock() {
      return nextId("lock");
    },
    async releaseScopedLock() {},
    async recordMetric(metricName) {
      state.metrics.push({ id: nextId("metric"), metricName, createdAt: new Date().toISOString() });
    },
    summary() {
      return {
        events: state.events,
        evidences: state.evidences,
        protocolSteps: state.protocolSteps,
        pdfInterceptions: state.pdfInterceptions,
        traces: state.traces,
        mappings: state.mappings,
        replays: state.replays,
        replayResults: state.replayResults,
        checkpoints: state.checkpoints,
        responseDiffs: state.responseDiffs,
        captchaAttempts: state.captchaAttempts,
        metrics: state.metrics,
        statusUpdates: state.statusUpdates
      };
    }
  };
}

function sanitizeFileName(fileName) {
  return path.basename(fileName).replace(/[^a-zA-Z0-9._-]/g, "_");
}

function normalizeEnv() {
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

main().catch((error) => {
  console.error(`[phase17-official-provider-live] ${error instanceof Error ? error.stack || error.message : error}`);
  process.exitCode = 1;
});
