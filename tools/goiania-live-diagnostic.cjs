const fs = require("node:fs/promises");
const fsSync = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { createRequire } = require("node:module");

const requireFromWorker = createRequire(path.resolve(process.cwd(), "apps", "fiscal-worker", "package.json"));
requireFromWorker("reflect-metadata");

const PRIMARY_REGISTRATION = "5211476";
const PRIMARY_EXPECTED_NAME = "ASET ENGENHARIA LTDA";
const FALLBACK_REGISTRATIONS = ["5776686", "5903531"];
const REPORT_PATH = path.resolve(process.cwd(), "RELATORIO_DIAGNOSTICO_GOIANIA_FUNCIONAMENTO.md");

async function main() {
  loadDotEnv(path.resolve(process.cwd(), ".env"));
  const envValidation = validateRequiredEnv();
  const runStamp = getRunStamp();
  const outputRoot = path.resolve(process.cwd(), "storage", "diagnostics", "goiania", runStamp);
  await fs.mkdir(outputRoot, { recursive: true });

  const environmentSummary = {
    GOIANIA_FLOW_MODE: process.env.GOIANIA_FLOW_MODE || null,
    GOIANIA_CAPTCHA_MODE: process.env.GOIANIA_CAPTCHA_MODE || null,
    CAPTCHA_PROVIDER_PRIMARY: process.env.CAPTCHA_PROVIDER_PRIMARY || null,
    CAPTCHA_PROVIDER_FALLBACK: process.env.CAPTCHA_PROVIDER_FALLBACK || null,
    CAPTCHA_PROVIDER_FAILOVER_ENABLED: process.env.CAPTCHA_PROVIDER_FAILOVER_ENABLED || null,
    TWOCAPTCHA_API_KEY: process.env.TWOCAPTCHA_API_KEY ? "[configured]" : null,
    GOIANIA_BATCH_CONCURRENCY: process.env.GOIANIA_BATCH_CONCURRENCY || null,
    GOIANIA_BATCH_DELAY_MS: process.env.GOIANIA_BATCH_DELAY_MS || null,
    GOIANIA_BATCH_MAX_RETRIES: process.env.GOIANIA_BATCH_MAX_RETRIES || null,
    SAFE_EMISSION_GUARD: process.env.SAFE_EMISSION_GUARD || null,
    GOIANIA_ALLOW_REAL_EMISSION: process.env.GOIANIA_ALLOW_REAL_EMISSION || null,
    GOIANIA_ALLOW_REAL_PDF_CAPTURE: process.env.GOIANIA_ALLOW_REAL_PDF_CAPTURE || null
  };

  await writeJson(path.join(outputRoot, "env-validation.json"), {
    generatedAt: new Date().toISOString(),
    outputRoot,
    valid: envValidation.valid,
    missing: envValidation.missing,
    mismatches: envValidation.mismatches,
    environmentSummary
  });

  if (!process.env.TWOCAPTCHA_API_KEY?.trim()) {
    const finalDecision = buildFinalDecision([], true);
    const aborted = {
      generatedAt: new Date().toISOString(),
      outputRoot,
      status: "ABORTED",
      reason: "TWOCAPTCHA_API_KEY_MISSING",
      envValidation,
      finalDecision
    };
    await writeJson(path.join(outputRoot, "result.json"), aborted);
    await writeReport({
      outputRoot,
      envValidation,
      preflight: null,
      diagnostics: [],
      finalDecision
    });
    console.log(JSON.stringify(aborted, null, 2));
    process.exitCode = 1;
    return;
  }

  normalizeEnvForDiagnostic();

  const preflight = await runPreflightBuild();
  const diagnostics = await runDiagnostics(outputRoot);
  const finalDecision = buildFinalDecision(diagnostics, false);

  await writeJson(path.join(outputRoot, "result.json"), {
    generatedAt: new Date().toISOString(),
    outputRoot,
    envValidation,
    preflight,
    diagnostics,
    finalDecision
  });

  await writeReport({
    outputRoot,
    envValidation,
    preflight,
    diagnostics,
    finalDecision
  });

  console.log(JSON.stringify({
    outputRoot,
    preflight,
    finalDecision,
    registrations: diagnostics.map((item) => ({
      registration: item.registration,
      status: item.status
    }))
  }, null, 2));
}

async function runPreflightBuild() {
  const paths = [
    path.resolve(process.cwd(), "packages", "shared", "dist", "index.js"),
    path.resolve(process.cwd(), "providers", "goiania", "dist", "index.js"),
    path.resolve(process.cwd(), "apps", "fiscal-worker", "dist", "worker.module.js")
  ];
  const missingBuildArtifacts = paths.filter((filePath) => !fsSync.existsSync(filePath));
  return {
    status: missingBuildArtifacts.length ? "MISSING_BUILD_ARTIFACTS" : "READY",
    missingBuildArtifacts
  };
}

async function runDiagnostics(outputRoot) {
  const diagnostics = [];
  let app = null;

  try {
    const { provider, appInstance, runtimeController } = await bootstrapProvider(outputRoot);
    app = appInstance;

    const first = await runSingleDiagnostic(provider, runtimeController, outputRoot, {
      registration: PRIMARY_REGISTRATION,
      expectedName: PRIMARY_EXPECTED_NAME
    });
    diagnostics.push(first);

    if (first.status === "MUNICIPAL_TEMPORARY_FAILURE") {
      for (const registration of FALLBACK_REGISTRATIONS) {
        diagnostics.push(await runSingleDiagnostic(provider, runtimeController, outputRoot, {
          registration,
          expectedName: null
        }));
      }
    }
  } finally {
    if (app) {
      await app.close().catch(() => undefined);
    }
  }

  return diagnostics;
}

async function bootstrapProvider(outputRoot) {
  const { NestFactory } = requireFromWorker("@nestjs/core");
  const { Module } = requireFromWorker("@nestjs/common");
  const shared = require(path.resolve(process.cwd(), "packages", "shared", "dist", "index.js"));
  const providerPkg = require(path.resolve(process.cwd(), "providers", "goiania", "dist", "index.js"));
  const runtimeController = createRuntimeController(outputRoot);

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
    providerPkg.TwoCaptchaBootstrapService,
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
      useFactory: runtimeController.factory
    }
  ];

  class GoianiaLiveDiagnosticModule {}
  Module({ providers: bindings })(GoianiaLiveDiagnosticModule);

  const app = await NestFactory.createApplicationContext(GoianiaLiveDiagnosticModule, { logger: false });
  const provider = app.get(providerPkg.GoianiaProvider);
  return { appInstance: app, provider, runtimeController };
}

function createRuntimeController(outputRoot) {
  let activeContext = null;
  return {
    setActiveContext(context) {
      activeContext = context;
    },
    factory() {
      return createRuntimeBridge(outputRoot, () => {
        if (!activeContext) {
          throw new Error("No active diagnostic context");
        }
        return activeContext;
      });
    }
  };
}

function createRuntimeBridge(_outputRoot, getActiveContext) {
  let counter = 0;
  const sessions = new Map();

  function nextId(prefix) {
    counter += 1;
    return `${prefix}-${counter}`;
  }

  function currentState() {
    const current = getActiveContext();
    if (!current.state) {
      current.state = createEmptyState();
    }
    return current.state;
  }

  return {
    async emitEvent(context, input) {
      currentState().events.push({ id: nextId("event"), context, ...input });
    },
    async persistEvidence(context, input) {
      const current = getActiveContext();
      const fileName = `${Date.now()}-${sanitizeFileName(input.fileName)}`;
      const filePath = path.join(current.registrationDir, fileName);
      const buffer = typeof input.content === "string" ? Buffer.from(input.content, "utf8") : Buffer.from(input.content);
      const checksum = createHash("sha256").update(buffer).digest("hex");
      await fs.mkdir(current.registrationDir, { recursive: true });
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
      currentState().evidences.push(record);
      return record;
    },
    async getActiveSession(context) {
      return sessions.get(context.providerCode) ?? null;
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
      sessions.set(context.providerCode, record);
      return record;
    },
    async persistNetworkTrace(context, input) {
      const record = { id: nextId("trace"), consultationId: context.consultationId, providerCode: context.providerCode, ...input, createdAt: new Date().toISOString() };
      currentState().traces.push(record);
      return record;
    },
    async persistPortalMapping(context, input) {
      const record = { id: nextId("mapping"), consultationId: context.consultationId, providerCode: context.providerCode, ...input, createdAt: new Date().toISOString() };
      currentState().mappings.push(record);
      return record;
    },
    async persistReplayAttempt(context, input) {
      const record = { id: nextId("replay"), consultationId: context.consultationId, providerCode: context.providerCode, ...input, createdAt: new Date().toISOString() };
      currentState().replays.push(record);
      return record;
    },
    async persistReplayResult(context, input) {
      const record = { id: nextId("replay-result"), consultationId: context.consultationId, providerCode: context.providerCode, ...input, createdAt: new Date().toISOString() };
      currentState().replayResults.push(record);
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
      currentState().checkpoints.push(record);
      return record;
    },
    async persistPdfInterception(context, input) {
      const record = { id: nextId("pdf"), consultationId: context.consultationId, providerCode: context.providerCode, ...input, createdAt: new Date().toISOString() };
      currentState().pdfInterceptions.push(record);
      return record;
    },
    async persistResponseDiff(context, input) {
      const record = { id: nextId("diff"), consultationId: context.consultationId, providerCode: context.providerCode, ...input, createdAt: new Date().toISOString() };
      currentState().responseDiffs.push(record);
      return record;
    },
    async persistProtocolStep(context, input) {
      const record = { id: nextId("protocol"), consultationId: context.consultationId, providerCode: context.providerCode, ...input, createdAt: new Date().toISOString() };
      currentState().protocolSteps.push(record);
      return record;
    },
    async updateConsultationStatus(context, input) {
      currentState().statusUpdates.push({ id: nextId("status"), consultationId: context.consultationId, ...input, createdAt: new Date().toISOString() });
    },
    async persistCaptchaSolverAttempt(context, input) {
      const record = { id: nextId("captcha"), consultationId: context.consultationId, providerCode: context.providerCode, ...input, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
      currentState().captchaAttempts.push(record);
      return record;
    },
    async invalidateSession(context, sessionId, reason) {
      const session = sessions.get(context.providerCode);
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
      currentState().metrics.push({ id: nextId("metric"), metricName, createdAt: new Date().toISOString() });
    }
  };
}

async function runSingleDiagnostic(provider, runtimeController, outputRoot, input) {
  const consultationId = `phase20-${input.registration}-${randomUUID()}`;
  const registrationDir = path.join(outputRoot, input.registration);
  await fs.mkdir(path.join(registrationDir, "duam"), { recursive: true });

  const activeContext = {
    registrationDir,
    state: createEmptyState()
  };

  runtimeController.setActiveContext(activeContext);

  const startedAt = Date.now();
  let providerResult = null;
  let providerError = null;

  try {
    providerResult = await provider.executeConsultation({
      consultationId,
      tenantId: "phase20-live",
      workspaceId: "phase20-live",
      providerId: "goiania",
      providerCode: "goiania",
      municipalRegistration: input.registration,
      correlationId: consultationId,
      retryCount: 0,
      metadata: {
        goianiaFlowMode: "portaltributos",
        expectedName: input.expectedName,
        allowFinalEmission: true,
        allowRealPdfCapture: true,
        safeReconMode: false,
        safePdfMode: false,
        goianiaDueDateMode: "real_execution",
        allowLocalDueDateFallback: false
      }
    });
  } catch (error) {
    providerError = error;
  }

  const summary = await exportDiagnosticArtifacts({
    input,
    registrationDir,
    consultationId,
    runtimeState: activeContext.state,
    providerResult,
    providerError,
    durationMs: Date.now() - startedAt
  });

  await writeJson(path.join(registrationDir, "result.json"), summary);
  return summary;
}

function createEmptyState() {
  return {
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
    metrics: [],
    statusUpdates: []
  };
}

async function exportDiagnosticArtifacts(input) {
  const { registrationDir, consultationId, runtimeState, providerResult, providerError, durationMs } = input;
  const dueDates = extractDueDates(runtimeState);
  const captcha = extractCaptcha(runtimeState);
  const captchaValidated = extractCaptchaValidation(runtimeState);
  const debtTrace = findLatestDebtTrace(runtimeState);
  const debtRequest = debtTrace?.requestBody ?? null;
  const debtResponse = parseResponsePreview(debtTrace?.responseBodyPreview);
  const debtMessage = extractDebtMessage(debtResponse) || extractDebtMessageFromError(providerError);
  const ownerName = normalizeNullableString(
    providerResult?.responsePayload?.ownerName ||
    providerResult?.metadata?.portalTributosContributorName ||
    extractOwnerNameFromDebtResponse(debtResponse)
  );
  const debts = extractDebtList(debtResponse, providerResult);
  const duam = await exportDuamArtifacts(registrationDir, runtimeState, providerResult);
  const afterSubmitHtml = await exportEvidenceByStage(registrationDir, runtimeState, "HTML_RECON", "after-submit", "after-submit.html");
  const afterSubmitPng = await exportEvidenceByStage(registrationDir, runtimeState, "SCREENSHOT_RECON", "after-submit", "after-submit.png");
  const networkHar = await exportEvidenceByType(registrationDir, runtimeState, "HAR_EXPORT", "network.har");
  const selectedDueDate = normalizeNullableString(providerResult?.metadata?.selectedDueDate || dueDates.selectedDate);
  const status = classifyStatus({
    providerError,
    debtMessage,
    debts,
    captcha,
    dueDates,
    captchaValidated,
    duam
  });

  await writeJson(path.join(registrationDir, "metadata.json"), {
    registration: input.input.registration,
    expectedName: input.input.expectedName,
    consultationId,
    ownerName,
    expectedNameMatched: Boolean(
      input.input.expectedName &&
      ownerName &&
      normalizeName(ownerName) === normalizeName(input.input.expectedName)
    ),
    durationMs,
    selectedDueDate,
    flowMode: providerResult?.metadata?.flowMode || "portaltributos",
    captchaProviderPrimary: providerResult?.metadata?.captchaProviderPrimary || captcha.provider,
    providerError: providerError ? String(providerError.message || providerError) : null
  });

  await writeJson(path.join(registrationDir, "captcha.json"), {
    provider: captcha.provider,
    requestId: captcha.requestId,
    latencyMs: captcha.latencyMs,
    pollingCount: captcha.pollingCount,
    validated: captchaValidated.validated,
    validationSuccess: captchaValidated.success,
    validationErrorCodes: captchaValidated.errorCodes,
    tokenSaved: false
  });

  await writeJson(path.join(registrationDir, "due-dates.json"), dueDates);
  await writeJson(path.join(registrationDir, "dataaction-consulta-debitos-request.json"), sanitizeSensitive(debtRequest));
  await writeJson(path.join(registrationDir, "dataaction-consulta-debitos-response.json"), sanitizeSensitive(debtResponse));

  return {
    registration: input.input.registration,
    expectedName: input.input.expectedName,
    consultationId,
    status,
    durationMs,
    ownerName,
    expectedNameMatched: Boolean(
      input.input.expectedName &&
      ownerName &&
      normalizeName(ownerName) === normalizeName(input.input.expectedName)
    ),
    dueDatesAvailable: dueDates.availableDates,
    selectedDueDate,
    captcha: {
      provider: captcha.provider,
      requestId: captcha.requestId,
      latencyMs: captcha.latencyMs,
      pollingCount: captcha.pollingCount,
      validated: captchaValidated.validated,
      validationSuccess: captchaValidated.success
    },
    serviceApiValidarRecaptcha: {
      reached: captchaValidated.validated,
      success: captchaValidated.success,
      errorCodes: captchaValidated.errorCodes
    },
    dataActionConsultaDebitos: {
      reached: Boolean(debtTrace),
      httpStatus: debtTrace?.responseStatus ?? null,
      message: debtMessage,
      debtsCount: debts.length
    },
    debts,
    duam,
    artifacts: {
      metadata: path.join(registrationDir, "metadata.json"),
      captcha: path.join(registrationDir, "captcha.json"),
      dueDates: path.join(registrationDir, "due-dates.json"),
      dataActionRequest: path.join(registrationDir, "dataaction-consulta-debitos-request.json"),
      dataActionResponse: path.join(registrationDir, "dataaction-consulta-debitos-response.json"),
      afterSubmitHtml,
      afterSubmitPng,
      networkHar
    },
    providerError: providerError ? String(providerError.message || providerError) : null
  };
}

async function exportDuamArtifacts(registrationDir, runtimeState, providerResult) {
  const duamKey = normalizeNullableString(providerResult?.metadata?.duamKey);
  const htmlEvidence = runtimeState.evidences.find((item) => item.evidenceType === "HTML_DUAM_CAPTURED");
  const pngEvidence = runtimeState.evidences.find((item) => item.evidenceType === "SCREENSHOT_PDF");
  const pdfEvidence = runtimeState.evidences.find((item) => item.evidenceType === "PDF_CAPTURED");

  const result = {
    duamKey,
    htmlCaptured: false,
    pngCaptured: false,
    pdfCaptured: false,
    files: {
      html: null,
      png: null,
      pdf: null
    }
  };

  if (!duamKey) {
    return result;
  }

  if (htmlEvidence?.filePath && fsSync.existsSync(htmlEvidence.filePath)) {
    result.files.html = path.join(registrationDir, "duam", `${duamKey}.html`);
    await fs.copyFile(htmlEvidence.filePath, result.files.html);
    result.htmlCaptured = true;
  }

  if (pngEvidence?.filePath && fsSync.existsSync(pngEvidence.filePath)) {
    result.files.png = path.join(registrationDir, "duam", `${duamKey}.png`);
    await fs.copyFile(pngEvidence.filePath, result.files.png);
    result.pngCaptured = true;
  }

  if (pdfEvidence?.filePath && fsSync.existsSync(pdfEvidence.filePath)) {
    result.files.pdf = path.join(registrationDir, "duam", `${duamKey}.pdf`);
    await fs.copyFile(pdfEvidence.filePath, result.files.pdf);
    result.pdfCaptured = true;
  }

  return result;
}

async function exportEvidenceByStage(registrationDir, runtimeState, evidenceType, stage, fileName) {
  const evidence = runtimeState.evidences.find((item) => item.evidenceType === evidenceType && item.metadata?.stage === stage);
  if (!evidence?.filePath || !fsSync.existsSync(evidence.filePath)) {
    return null;
  }
  const targetPath = path.join(registrationDir, fileName);
  await fs.copyFile(evidence.filePath, targetPath);
  return targetPath;
}

async function exportEvidenceByType(registrationDir, runtimeState, evidenceType, fileName) {
  const evidence = runtimeState.evidences.find((item) => item.evidenceType === evidenceType);
  if (!evidence?.filePath || !fsSync.existsSync(evidence.filePath)) {
    return null;
  }
  const targetPath = path.join(registrationDir, fileName);
  await fs.copyFile(evidence.filePath, targetPath);
  return targetPath;
}

function extractDueDates(runtimeState) {
  const dueDateStep = runtimeState.protocolSteps.find((item) => item.stepKey === "before-captcha-with-future-due-date");
  const stepMeta = ensureObject(dueDateStep?.metadata);
  const dueDateEvent = runtimeState.events.find((item) => item.type === "DUE_DATE_SELECTED");
  const eventMeta = ensureObject(dueDateEvent?.metadata);
  const availableDates = Array.isArray(eventMeta.options)
    ? eventMeta.options.map((item) => normalizeNullableString(item?.label || item?.value)).filter(Boolean)
    : [];

  return {
    availableDates,
    selectedDate: normalizeNullableString(stepMeta.selectedDueDate || eventMeta.selectedValue || eventMeta.selectedDate),
    source: normalizeNullableString(stepMeta.dueDateSource || eventMeta.origin || eventMeta.source),
    selectionStrategy: normalizeNullableString(stepMeta.dueDateSelectionStrategy || eventMeta.selectionStrategy),
    selectedIsFuture: Boolean(stepMeta.dueDateSelectedIsFuture),
    dueDateExistsInDropdown: stepMeta.dueDateExistsInDropdown ?? null,
    dueDateSelectedInDom: stepMeta.dueDateSelectedInDom ?? null
  };
}

function extractCaptcha(runtimeState) {
  const attempt = runtimeState.captchaAttempts.at(-1);
  const metadata = ensureObject(attempt?.metadata);
  return {
    provider: normalizeNullableString(attempt?.provider || metadata.provider) || "2captcha",
    requestId: normalizeNullableString(attempt?.requestId || metadata.requestId || metadata.taskId),
    latencyMs: attempt?.latencyMs ?? metadata.latencyMs ?? null,
    pollingCount: attempt?.pollingCount ?? metadata.pollingCount ?? null
  };
}

function extractCaptchaValidation(runtimeState) {
  const trace = [...runtimeState.traces].reverse().find((item) => String(item.requestUrl || "").includes("ServiceAPIValidarReCaptcha"));
  const payload = parseResponsePreview(trace?.responseBodyPreview);
  const validation = ensureObject(payload?.data?.RespostaVerificacao);
  const errorCodes = Array.isArray(validation?.ErrorCodes?.List) ? validation.ErrorCodes.List : [];
  return {
    validated: Boolean(trace),
    success: validation?.Success === true,
    errorCodes
  };
}

function findLatestDebtTrace(runtimeState) {
  return [...runtimeState.traces].reverse().find((item) => String(item.requestUrl || "").includes("DataActionConsultaDebitos")) || null;
}

function extractDebtMessage(responsePayload) {
  const data = ensureObject(responsePayload?.data);
  const dadosDebitos = ensureObject(data.DadosDebitos);
  return normalizeNullableString(data.Mensagem || dadosDebitos.Mensagem);
}

function extractDebtMessageFromError(error) {
  const message = normalizeNullableString(error?.message || error);
  if (!message) {
    return null;
  }
  if (/estamos tendo dificuldades em obter a listagem de debitos/i.test(stripAccents(message))) {
    return message;
  }
  return null;
}

function extractOwnerNameFromDebtResponse(responsePayload) {
  const data = ensureObject(responsePayload?.data);
  const dadosDebitos = ensureObject(data.DadosDebitos);
  return normalizeNullableString(dadosDebitos.NomeContribuinte);
}

function extractDebtList(responsePayload, providerResult) {
  const data = ensureObject(responsePayload?.data);
  const dadosDebitos = ensureObject(data.DadosDebitos);
  const list = Array.isArray(dadosDebitos?.Debitos?.List) ? dadosDebitos.Debitos.List : [];
  if (list.length) {
    return list;
  }
  return Array.isArray(providerResult?.responsePayload?.debts) ? providerResult.responsePayload.debts : [];
}

function classifyStatus(input) {
  if (input.debtMessage && /estamos tendo dificuldades em obter a listagem de debitos/i.test(stripAccents(input.debtMessage))) {
    return "MUNICIPAL_TEMPORARY_FAILURE";
  }
  if (input.debts.length > 0) {
    return "WORKING_WITH_DEBTS";
  }
  if (input.captchaValidated.validated && input.captchaValidated.success && input.debtMessage && /nao foram encontradas guias|nenhum debito|sem debitos/i.test(stripAccents(input.debtMessage))) {
    return "WORKING_NO_DEBTS_CONFIRMED";
  }
  if (input.providerError) {
    const message = stripAccents(String(input.providerError.message || input.providerError));
    if (message.includes("captcha") || message.includes("twocaptcha")) {
      return "CAPTCHA_FAILED";
    }
    if (message.includes("data") || message.includes("venc")) {
      return "DUE_DATE_FAILED";
    }
    if (message.includes("session")) {
      return "SESSION_FAILED";
    }
    if (message.includes("payload") || message.includes("json") || message.includes("parse") || message.includes("schema")) {
      return "PAYLOAD_FAILED";
    }
    if (message.includes("duam") || message.includes("pdf") || message.includes("scarr") || message.includes("emission")) {
      return "EMISSION_FAILED";
    }
    return "UNKNOWN_FAILED";
  }
  if (!input.captcha.requestId) {
    return "CAPTCHA_FAILED";
  }
  if (!input.dueDates.selectedDate) {
    return "DUE_DATE_FAILED";
  }
  if (input.duam.duamKey && (!input.duam.htmlCaptured || !input.duam.pdfCaptured)) {
    return "EMISSION_FAILED";
  }
  return "UNKNOWN_FAILED";
}

function buildFinalDecision(diagnostics, aborted) {
  const anyCaptchaWorked = diagnostics.some((item) => item.captcha.requestId);
  const anyDataActionWorked = diagnostics.some((item) => item.dataActionConsultaDebitos.reached);
  const anyMunicipalTemporaryFailure = diagnostics.some((item) => item.status === "MUNICIPAL_TEMPORARY_FAILURE");
  const anyDebts = diagnostics.some((item) => item.debts.length > 0);
  const anyNoDebtsConfirmed = diagnostics.some((item) => item.status === "WORKING_NO_DEBTS_CONFIRMED");
  const anyDuam = diagnostics.some((item) => item.duam.duamKey);
  const anyPdf = diagnostics.some((item) => item.duam.pdfCaptured);
  const anyHtml = diagnostics.some((item) => item.artifacts.afterSubmitHtml || item.duam.htmlCaptured);

  let goianiaWorkingNow = "NAO";
  if (!aborted && !anyMunicipalTemporaryFailure && (anyDebts || anyNoDebtsConfirmed)) {
    goianiaWorkingNow = "SIM";
  } else if (!aborted && anyCaptchaWorked && anyDataActionWorked) {
    goianiaWorkingNow = "PARCIAL";
  }

  return {
    goianiaWorkingNow,
    twoCaptchaWorked: anyCaptchaWorked ? "SIM" : "NAO",
    dataActionWorked: anyDataActionWorked ? "SIM" : "NAO",
    municipalTemporaryFailureStillOccurs: anyMunicipalTemporaryFailure ? "SIM" : "NAO",
    debtsReturned: anyDebts ? "SIM" : "NAO",
    duamCaptured: anyDuam ? "SIM" : "NAO",
    pdfCaptured: anyPdf ? "SIM" : "NAO",
    htmlCaptured: anyHtml ? "SIM" : "NAO",
    canStartFullBatch: !aborted && !anyMunicipalTemporaryFailure && (anyDebts || anyNoDebtsConfirmed) ? "SIM" : "NAO"
  };
}

async function writeReport(input) {
  const lines = [
    "# RELATORIO_DIAGNOSTICO_GOIANIA_FUNCIONAMENTO",
    "",
    "## Resumo executivo",
    "",
    `Goiania esta funcionando agora? ${input.finalDecision.goianiaWorkingNow}`,
    `2Captcha funcionou? ${input.finalDecision.twoCaptchaWorked}`,
    `DataActionConsultaDebitos funcionou? ${input.finalDecision.dataActionWorked}`,
    `O erro municipal temporario ainda ocorre? ${input.finalDecision.municipalTemporaryFailureStillOccurs}`,
    `Houve debitos retornados? ${input.finalDecision.debtsReturned}`,
    `DUAM foi capturado? ${input.finalDecision.duamCaptured}`,
    `PDF foi capturado? ${input.finalDecision.pdfCaptured}`,
    `HTML foi capturado? ${input.finalDecision.htmlCaptured}`,
    `Pode iniciar lote completo? ${input.finalDecision.canStartFullBatch}`,
    "",
    "## Configuracao usada",
    "",
    `Pasta de saida: \`${input.outputRoot}\``,
    `GOIANIA_FLOW_MODE=\`${process.env.GOIANIA_FLOW_MODE}\``,
    `GOIANIA_CAPTCHA_MODE=\`${process.env.GOIANIA_CAPTCHA_MODE}\``,
    `CAPTCHA_PROVIDER_PRIMARY=\`${process.env.CAPTCHA_PROVIDER_PRIMARY}\``,
    `CAPTCHA_PROVIDER_FALLBACK=\`${process.env.CAPTCHA_PROVIDER_FALLBACK}\``,
    `CAPTCHA_PROVIDER_FAILOVER_ENABLED=\`${process.env.CAPTCHA_PROVIDER_FAILOVER_ENABLED}\``,
    `GOIANIA_BATCH_CONCURRENCY=\`${process.env.GOIANIA_BATCH_CONCURRENCY}\``,
    `GOIANIA_BATCH_DELAY_MS=\`${process.env.GOIANIA_BATCH_DELAY_MS}\``,
    `GOIANIA_BATCH_MAX_RETRIES=\`${process.env.GOIANIA_BATCH_MAX_RETRIES}\``,
    `SAFE_EMISSION_GUARD=\`${process.env.SAFE_EMISSION_GUARD}\``,
    `GOIANIA_ALLOW_REAL_EMISSION=\`${process.env.GOIANIA_ALLOW_REAL_EMISSION}\``,
    `GOIANIA_ALLOW_REAL_PDF_CAPTURE=\`${process.env.GOIANIA_ALLOW_REAL_PDF_CAPTURE}\``,
    `TWOCAPTCHA_API_KEY configurada? ${process.env.TWOCAPTCHA_API_KEY ? "SIM" : "NAO"}`,
    "",
    "## Pre-validacoes",
    "",
    `Build artifacts prontos para execucao live? ${input.preflight?.status === "READY" ? "SIM" : "NAO"}`,
    ...(input.preflight?.missingBuildArtifacts?.length
      ? input.preflight.missingBuildArtifacts.map((item) => `Artifact ausente: ${item}`)
      : ["Nenhum artifact de build ausente detectado."]),
    ...(input.envValidation.mismatches.length
      ? input.envValidation.mismatches.map((item) => `Configuracao divergente detectada: ${item}`)
      : ["Nenhuma divergencia de configuracao obrigatoria encontrada."]),
    "",
    "## Inscricoes testadas",
    "",
    ...(input.diagnostics.length
      ? input.diagnostics.map((item) => `- ${item.registration}`)
      : ["- nenhuma; execucao abortada antes da abertura do portal."]),
    "",
    "## Resultado por inscricao",
    ""
  ];

  for (const item of input.diagnostics) {
    lines.push(`### ${item.registration}`);
    lines.push("");
    lines.push(`Status: \`${item.status}\``);
    lines.push(`Nome esperado: \`${item.expectedName || "n/a"}\``);
    lines.push(`Nome retornado: \`${item.ownerName || "n/a"}\``);
    lines.push(`Data selecionada: \`${item.selectedDueDate || "n/a"}\``);
    lines.push(`Datas disponiveis: ${item.dueDatesAvailable.length ? item.dueDatesAvailable.map((value) => `\`${value}\``).join(", ") : "nenhuma capturada"}`);
    lines.push(`2Captcha requestId: \`${item.captcha.requestId || "n/a"}\``);
    lines.push(`Tempo de resolucao captcha: \`${item.captcha.latencyMs ?? "n/a"} ms\``);
    lines.push(`Resultado ServiceAPIValidarReCaptcha: \`${item.serviceApiValidarRecaptcha.reached ? `reached / success=${item.serviceApiValidarRecaptcha.success}` : "not reached"}\``);
    lines.push(`Resultado DataActionConsultaDebitos: \`${item.dataActionConsultaDebitos.reached ? `HTTP ${item.dataActionConsultaDebitos.httpStatus}` : "not reached"}\``);
    lines.push(`Mensagem municipal: \`${item.dataActionConsultaDebitos.message || "nenhuma"}\``);
    lines.push(`Debitos encontrados: \`${item.debts.length}\``);
    lines.push(`DUAM gerado: \`${item.duam.duamKey || "nao"}\``);
    lines.push(`Artefatos salvos: \`${registrationArtifactSummary(item)}\``);
    lines.push("");
  }

  lines.push("## Diagnostico final");
  lines.push("");
  if (input.finalDecision.goianiaWorkingNow === "SIM") {
    lines.push("O fluxo oficial atual respondeu normalmente, sem mensagem temporaria municipal.");
  } else if (input.finalDecision.goianiaWorkingNow === "PARCIAL") {
    lines.push("O fluxo oficial atual avancou com captcha valido e atingiu DataActionConsultaDebitos, mas nao ha evidencia suficiente para liberar operacao plena.");
  } else {
    lines.push("Goiania nao pode ser declarada funcional nesta rodada.");
  }
  lines.push("");
  lines.push("## Recomendacao operacional");
  lines.push("");
  if (input.finalDecision.canStartFullBatch === "SIM") {
    lines.push("Pode iniciar lote completo mantendo o fluxo oficial atual.");
  } else {
    lines.push("Nao iniciar lote completo enquanto houver falha municipal temporaria ou ausencia de evidencia de debito/sem-debito confirmado.");
  }

  await fs.writeFile(REPORT_PATH, `${lines.join("\n")}\n`, "utf8");
}

function registrationArtifactSummary(item) {
  return [
    item.artifacts.metadata ? "metadata.json" : null,
    item.artifacts.captcha ? "captcha.json" : null,
    item.artifacts.dueDates ? "due-dates.json" : null,
    item.artifacts.dataActionRequest ? "dataaction-consulta-debitos-request.json" : null,
    item.artifacts.dataActionResponse ? "dataaction-consulta-debitos-response.json" : null,
    item.artifacts.afterSubmitHtml ? "after-submit.html" : null,
    item.artifacts.afterSubmitPng ? "after-submit.png" : null,
    item.artifacts.networkHar ? "network.har" : null,
    item.duam.files.html ? "duam.html" : null,
    item.duam.files.png ? "duam.png" : null,
    item.duam.files.pdf ? "duam.pdf" : null
  ].filter(Boolean).join(", ");
}

function validateRequiredEnv() {
  const expected = {
    GOIANIA_FLOW_MODE: "portaltributos",
    GOIANIA_CAPTCHA_MODE: "automatic",
    CAPTCHA_PROVIDER_PRIMARY: "2captcha",
    CAPTCHA_PROVIDER_FALLBACK: "nopecha_extension",
    CAPTCHA_PROVIDER_FAILOVER_ENABLED: "true",
    GOIANIA_BATCH_CONCURRENCY: "1",
    GOIANIA_BATCH_DELAY_MS: "5000",
    GOIANIA_BATCH_MAX_RETRIES: "1",
    SAFE_EMISSION_GUARD: "true",
    GOIANIA_ALLOW_REAL_EMISSION: "true",
    GOIANIA_ALLOW_REAL_PDF_CAPTURE: "true"
  };

  const missing = [];
  const mismatches = [];

  for (const [key, expectedValue] of Object.entries(expected)) {
    const currentValue = process.env[key];
    if (!currentValue) {
      missing.push(key);
      continue;
    }
    if (String(currentValue).trim().toLowerCase() !== String(expectedValue).trim().toLowerCase()) {
      mismatches.push(`${key}: esperado=${expectedValue} atual=${currentValue}`);
    }
  }

  if (!process.env.TWOCAPTCHA_API_KEY?.trim()) {
    missing.push("TWOCAPTCHA_API_KEY");
  }

  return {
    valid: missing.length === 0 && mismatches.length === 0,
    missing,
    mismatches
  };
}

function normalizeEnvForDiagnostic() {
  process.env.GOIANIA_FLOW_MODE = "portaltributos";
  process.env.GOIANIA_CAPTCHA_MODE = "automatic";
  process.env.CAPTCHA_PROVIDER_PRIMARY = "2captcha";
  process.env.CAPTCHA_PROVIDER_FALLBACK = "nopecha_extension";
  process.env.CAPTCHA_PROVIDER_FAILOVER_ENABLED = "true";
  process.env.GOIANIA_BATCH_CONCURRENCY = "1";
  process.env.GOIANIA_BATCH_DELAY_MS = "5000";
  process.env.GOIANIA_BATCH_MAX_RETRIES = "1";
  process.env.SAFE_EMISSION_GUARD = "true";
  process.env.GOIANIA_ALLOW_REAL_EMISSION = "true";
  process.env.GOIANIA_ALLOW_REAL_PDF_CAPTURE = "true";
  process.env.GOIANIA_DUE_DATE_MODE = "real_execution";
  process.env.GOIANIA_ALLOW_LOCAL_DUE_DATE_FALLBACK = "false";
  process.env.SAFE_RECON_MODE = "false";
  process.env.SAFE_PDF_MODE = "false";
  process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
}

async function writeJson(filePath, payload) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, JSON.stringify(payload, null, 2), "utf8");
}

function parseResponsePreview(value) {
  const text = normalizeNullableString(value);
  if (!text) {
    return null;
  }
  const index = text.indexOf("{");
  if (index === -1) {
    return null;
  }
  try {
    return JSON.parse(text.slice(index));
  } catch {
    return null;
  }
}

function stripAccents(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function normalizeName(value) {
  return stripAccents(value).replace(/\s+/g, " ").trim();
}

function sanitizeSensitive(value) {
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeSensitive(item));
  }
  if (!value || typeof value !== "object") {
    return value;
  }
  const result = {};
  for (const [key, current] of Object.entries(value)) {
    if (/cookie|authorization|token|captcha|recaptcha|secret|apikey|api_key/i.test(key)) {
      result[key] = "***";
    } else {
      result[key] = sanitizeSensitive(current);
    }
  }
  return result;
}

function ensureObject(value) {
  return value && typeof value === "object" ? value : {};
}

function normalizeNullableString(value) {
  const normalized = String(value ?? "").trim();
  return normalized || null;
}

function sanitizeFileName(fileName) {
  return path.basename(fileName).replace(/[^a-zA-Z0-9._-]/g, "_");
}

function getRunStamp() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  }).formatToParts(new Date());
  const map = Object.fromEntries(parts.filter((part) => part.type !== "literal").map((part) => [part.type, part.value]));
  return `${map.year}-${map.month}-${map.day}-${map.hour}-${map.minute}`;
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
  const message = error instanceof Error ? error.stack || error.message : String(error);
  console.error(`[goiania-live-diagnostic] ${message}`);
  process.exitCode = 1;
});
