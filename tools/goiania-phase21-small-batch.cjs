const fs = require("node:fs/promises");
const fsSync = require("node:fs");
const path = require("node:path");
const { randomUUID, createHash } = require("node:crypto");
const { createRequire } = require("node:module");

const requireFromWorker = createRequire(path.resolve(process.cwd(), "apps", "fiscal-worker", "package.json"));
requireFromWorker("reflect-metadata");

const REGISTRATIONS = ["5211476", "5776686", "5903531"];
const REPORT_PATH = path.resolve(process.cwd(), "RELATORIO_FASE_21_SMALL_BATCH_OFFICIAL_DUAM_CAPTURE.md");
const STORAGE_ROOT = path.resolve(process.cwd(), "storage", "taxas-goiania");

async function main() {
  loadDotEnv(path.resolve(process.cwd(), ".env"));
  normalizeEnv();

  const batchDate = getBrazilDateStamp();
  const batchRoot = path.join(STORAGE_ROOT, batchDate);
  await fs.mkdir(batchRoot, { recursive: true });

  const { provider, appInstance, runtimeController } = await bootstrapProvider();
  const results = [];
  const startedAt = Date.now();

  try {
    for (let index = 0; index < REGISTRATIONS.length; index += 1) {
      const registration = REGISTRATIONS[index];
      const tempDir = path.join(batchRoot, registration);
      await fs.mkdir(path.join(tempDir, "duam"), { recursive: true });
      await fs.mkdir(path.join(tempDir, "traces"), { recursive: true });

      const activeContext = {
        registrationDir: tempDir,
        state: createEmptyState()
      };
      runtimeController.setActiveContext(activeContext);

      let providerResult = null;
      let providerError = null;
      const consultationId = `phase21-${registration}-${randomUUID()}`;
      const startedItemAt = Date.now();

      try {
        providerResult = await provider.executeConsultation({
          consultationId,
          tenantId: "phase21-small-batch",
          workspaceId: "phase21-small-batch",
          providerId: "goiania",
          providerCode: "goiania",
          municipalRegistration: registration,
          correlationId: consultationId,
          retryCount: 0,
          metadata: {
            goianiaFlowMode: "portaltributos",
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

      const exported = await exportRegistrationArtifacts({
        batchRoot,
        registration,
        consultationId,
        runtimeState: activeContext.state,
        providerResult,
        providerError,
        durationMs: Date.now() - startedItemAt
      });
      results.push(exported);

      if (index < REGISTRATIONS.length - 1) {
        await delay(Math.max(0, Number(process.env.GOIANIA_BATCH_DELAY_MS || 5000)));
      }
    }
  } finally {
    await appInstance.close().catch(() => undefined);
  }

  const summary = buildSummary(batchRoot, results, Date.now() - startedAt);
  await fs.writeFile(path.join(batchRoot, "resultado.json"), JSON.stringify({ summary, results }, null, 2), "utf8");
  await fs.writeFile(path.join(batchRoot, "resultado.csv"), renderCsv(results), "utf8");
  await fs.writeFile(path.join(batchRoot, "RELATORIO_LOTE_PEQUENO_DUAM_OFICIAL.md"), renderBatchReport(summary, results), "utf8");
  await fs.writeFile(REPORT_PATH, renderPhaseReport(summary, results), "utf8");

  console.log(JSON.stringify({ batchRoot, summary }, null, 2));
}

async function bootstrapProvider() {
  const { NestFactory } = requireFromWorker("@nestjs/core");
  const { Module } = requireFromWorker("@nestjs/common");
  const shared = require(path.resolve(process.cwd(), "packages", "shared", "dist", "index.js"));
  const providerPkg = require(path.resolve(process.cwd(), "providers", "goiania", "dist", "index.js"));
  const runtimeController = createRuntimeController();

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

  class GoianiaPhase21Module {}
  Module({ providers: bindings })(GoianiaPhase21Module);

  const app = await NestFactory.createApplicationContext(GoianiaPhase21Module, { logger: false });
  return {
    appInstance: app,
    provider: app.get(providerPkg.GoianiaProvider),
    runtimeController
  };
}

function createRuntimeController() {
  let activeContext = null;
  return {
    setActiveContext(context) {
      activeContext = context;
    },
    factory() {
      return createRuntimeBridge(() => {
        if (!activeContext) {
          throw new Error("No active phase21 context");
        }
        return activeContext;
      });
    }
  };
}

function createRuntimeBridge(getActiveContext) {
  let counter = 0;
  const sessions = new Map();
  const nextId = (prefix) => `${prefix}-${++counter}`;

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
      const record = { id: nextId("checkpoint"), consultationId: context.consultationId, providerCode: context.providerCode, ...input, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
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

async function exportRegistrationArtifacts(input) {
  const { batchRoot, registration, consultationId, runtimeState, providerResult, providerError, durationMs } = input;
  const tempDir = path.join(batchRoot, registration);
  const dueDates = extractDueDates(runtimeState);
  const captcha = extractCaptcha(runtimeState);
  const captchaValidated = extractCaptchaValidation(runtimeState);
  const debtTrace = findLatestDebtTrace(runtimeState);
  const debtResponse = parseResponsePreview(debtTrace?.responseBodyPreview);
  const ownerName = normalizeNullableString(
    providerResult?.responsePayload?.ownerName ||
    providerResult?.metadata?.portalTributosContributorName ||
    extractOwnerNameFromDebtResponse(debtResponse)
  ) || registration;
  const folderName = `${registration}__${sanitizeWindowsFolderName(ownerName)}`;
  const finalDir = path.join(batchRoot, folderName);
  await fs.rm(finalDir, { recursive: true, force: true }).catch(() => undefined);
  await copyDirectory(tempDir, finalDir);
  await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);

  const debts = extractDebtList(debtResponse, providerResult);
  const debtEligibility = await analyzeDebtEligibility(path.join(finalDir, "consulta.html"));
  const officialDuamKey = extractOfficialDuamKey(runtimeState, providerResult);
  const localDuamKey = normalizeNullableString(providerResult?.metadata?.duamKey) || officialDuamKey;
  const duamKeyMatches = Boolean(officialDuamKey && localDuamKey && officialDuamKey === localDuamKey);
  const municipalDiagnostics = extractMunicipalDiagnostics(runtimeState, providerError);
  const files = {
    consultaHtml: fileIfExists(path.join(finalDir, "consulta.html")),
    consultaPng: fileIfExists(path.join(finalDir, "consulta.png")),
    duamHtml: officialDuamKey ? fileIfExists(path.join(finalDir, "duam", `${officialDuamKey}.html`)) : null,
    duamPng: officialDuamKey ? fileIfExists(path.join(finalDir, "duam", `${officialDuamKey}.png`)) : null,
    duamPdf: officialDuamKey ? fileIfExists(path.join(finalDir, "duam", `${officialDuamKey}.pdf`)) : null
  };

  await fs.writeFile(path.join(finalDir, "debitos.json"), JSON.stringify(debts, null, 2), "utf8");
  await fs.writeFile(path.join(finalDir, "traces", "network.json"), JSON.stringify(maskSensitive(runtimeState.traces), null, 2), "utf8");
  await fs.writeFile(path.join(finalDir, "traces", "protocol.json"), JSON.stringify(maskSensitive(runtimeState.protocolSteps), null, 2), "utf8");
  await fs.writeFile(path.join(finalDir, "traces", "emission-network.json"), JSON.stringify(maskSensitive(runtimeState.traces.filter((item) => /ServiceAPIConsultaDebito|SCARR32010S2|scarr32010s2/i.test(String(item.requestUrl || "")))), null, 2), "utf8");
  await fs.writeFile(path.join(finalDir, "traces", "emission-protocol.json"), JSON.stringify(maskSensitive(runtimeState.protocolSteps.filter((item) => String(item.stepKind || "").toUpperCase() === "EMISSION" || /duam|emission|consulta-debito/i.test(String(item.stepKey || "")))), null, 2), "utf8");

  const metadata = {
    consultationId,
    registration,
    ownerName,
    durationMs,
    selectedDueDate: normalizeNullableString(providerResult?.metadata?.selectedDueDate || dueDates.selectedDate),
    captcha,
    captchaValidated,
    debtsCount: debts.length,
    enabledDebtsCount: debtEligibility.enabledCount,
    disabledDebtsCount: debtEligibility.disabledCount,
    officialDuamKey,
    localDuamKey,
    duamKeyMatches,
    providerError: providerError ? String(providerError.message || providerError) : null,
    municipalDiagnostics,
    files
  };
  await fs.writeFile(path.join(finalDir, "metadata.json"), JSON.stringify(metadata, null, 2), "utf8");

  if (municipalDiagnostics.shouldPersist) {
    await fs.writeFile(path.join(finalDir, "municipal-error.json"), JSON.stringify(municipalDiagnostics, null, 2), "utf8");
  }

  const status = classifyBatchStatus({
    providerError,
    debts,
    debtEligibility,
    municipalDiagnostics,
    files,
    captchaValidated,
    captcha,
    runtimeState
  });

  return {
    municipalRegistration: registration,
    consultationId,
    ownerName,
    selectedDueDate: metadata.selectedDueDate,
    requestId: captcha.requestId,
    debtsCount: debts.length,
    enabledDebtsCount: debtEligibility.enabledCount,
    disabledDebtsCount: debtEligibility.disabledCount,
    htmlCaptured: Boolean(files.duamHtml),
    pdfCaptured: Boolean(files.duamPdf),
    artifactType: files.duamPdf ? "PDF" : (files.duamHtml ? "HTML" : null),
    duamKeys: normalizeStringArray([officialDuamKey, localDuamKey]),
    officialDuamKey,
    localDuamKey,
    duamKeyMatches,
    exportFolder: finalDir,
    failedReason: providerError ? String(providerError.message || providerError) : null,
    municipalMessage: municipalDiagnostics.message,
    captchaSolved: Boolean(captcha.requestId),
    durationMs,
    consultationStatus: providerResult ? (providerResult.partial ? "PARTIAL_SUCCESS" : "SUCCESS") : "FAILED",
    batchStatus: status,
    databaseUpdated: false
  };
}

function classifyBatchStatus(input) {
  if (input.municipalDiagnostics.classification === "MUNICIPAL_TEMPORARY_FAILURE") {
    return "MUNICIPAL_TEMPORARY_FAILURE";
  }
  if (input.providerError) {
    const text = stripAccents(String(input.providerError.message || input.providerError));
    if (text.includes("captcha") || text.includes("twocaptcha")) {
      return "FAILED_CAPTCHA";
    }
    if (text.includes("scarr")) {
      return "FAILED_SCARR";
    }
    if (text.includes("duam") || text.includes("emission")) {
      return "FAILED_EMISSION";
    }
    return "FAILED_UNKNOWN";
  }
  if (!input.debts.length) {
    return "SUCCESS_NO_DEBTS_CONFIRMED";
  }
  if (input.files.duamPdf) {
    return "SUCCESS_PDF_DUAM_CAPTURED";
  }
  if (input.files.duamHtml) {
    return "SUCCESS_HTML_DUAM_CAPTURED";
  }
  if (input.debtEligibility.enabledCount === 0) {
    return "SUCCESS_WITH_DEBTS_NOT_EMISSIBLE";
  }
  if (input.runtimeState.traces.some((item) => /ServiceAPIConsultaDebito/i.test(String(item.requestUrl || "")))) {
    return "FAILED_SCARR";
  }
  return "FAILED_EMISSION";
}

function buildSummary(batchRoot, results, totalElapsedMs) {
  const failures = results.filter((item) => item.batchStatus.startsWith("FAILED_"));
  const temporaryFailures = results.filter((item) => item.batchStatus === "MUNICIPAL_TEMPORARY_FAILURE");
  const html = results.filter((item) => item.batchStatus === "SUCCESS_HTML_DUAM_CAPTURED");
  const pdf = results.filter((item) => item.batchStatus === "SUCCESS_PDF_DUAM_CAPTURED");
  const noDebts = results.filter((item) => item.batchStatus === "SUCCESS_NO_DEBTS_CONFIRMED");
  const notEmissible = results.filter((item) => item.batchStatus === "SUCCESS_WITH_DEBTS_NOT_EMISSIBLE");
  const canStartFullBatch = failures.length === 0 && temporaryFailures.length === 0 && (html.length > 0 || pdf.length > 0 || noDebts.length > 0 || notEmissible.length > 0);
  return {
    batchRoot,
    totalRegistrations: results.length,
    totalElapsedMs,
    totalHtml: html.length,
    totalPdf: pdf.length,
    totalNoDebts: noDebts.length,
    totalNotEmissible: notEmissible.length,
    totalTemporaryFailures: temporaryFailures.length,
    totalFailures: failures.length,
    canStartFullBatch
  };
}

function renderCsv(results) {
  const header = ["inscricao", "status", "ownerName", "selectedDueDate", "requestId", "debtsCount", "enabledDebtsCount", "disabledDebtsCount", "duamHtml", "duamPdf", "officialDuamKey", "localDuamKey", "duamKeyMatches", "exportFolder", "failedReason"];
  const lines = [header.join(",")];
  for (const item of results) {
    lines.push([
      csvEscape(item.municipalRegistration),
      csvEscape(item.batchStatus),
      csvEscape(item.ownerName || ""),
      csvEscape(item.selectedDueDate || ""),
      csvEscape(item.requestId || ""),
      csvEscape(String(item.debtsCount)),
      csvEscape(String(item.enabledDebtsCount)),
      csvEscape(String(item.disabledDebtsCount)),
      csvEscape(String(item.htmlCaptured)),
      csvEscape(String(item.pdfCaptured)),
      csvEscape(item.officialDuamKey || ""),
      csvEscape(item.localDuamKey || ""),
      csvEscape(String(item.duamKeyMatches)),
      csvEscape(item.exportFolder || ""),
      csvEscape(item.failedReason || "")
    ].join(","));
  }
  return `${lines.join("\n")}\n`;
}

function renderBatchReport(summary, results) {
  return [
    "# RELATORIO_LOTE_PEQUENO_DUAM_OFICIAL",
    "",
    `- Pasta base: ${summary.batchRoot}`,
    `- Total de inscricoes: ${summary.totalRegistrations}`,
    `- HTML DUAM salvo: ${summary.totalHtml}`,
    `- PDF salvo: ${summary.totalPdf}`,
    `- Sem debitos: ${summary.totalNoDebts}`,
    `- Debitos nao emissiveis: ${summary.totalNotEmissible}`,
    `- Falha municipal temporaria: ${summary.totalTemporaryFailures}`,
    `- Falhas: ${summary.totalFailures}`,
    `- Pode iniciar lote completo? ${summary.canStartFullBatch ? "SIM" : "NAO"}`,
    "",
    "## Resultado por inscricao",
    "",
    ...results.map((item) => `- ${item.municipalRegistration}: ${item.batchStatus} | habilitados=${item.enabledDebtsCount} | desabilitados=${item.disabledDebtsCount} | html=${item.htmlCaptured} | pdf=${item.pdfCaptured} | pasta=${item.exportFolder}`)
  ].join("\n");
}

function renderPhaseReport(summary, results) {
  return [
    "# RELATORIO_FASE_21_SMALL_BATCH_OFFICIAL_DUAM_CAPTURE",
    "",
    `O lote pequeno foi executado ate o fim? ${results.length === 3 ? "SIM" : "NAO"}`,
    "",
    "## Resultado por inscricao",
    "",
    ...results.map((item) => `- ${item.municipalRegistration}: 2Captcha=${item.captchaSolved ? "SIM" : "NAO"} | DataActionConsultaDebitos=${item.debtsCount > 0 ? "SIM" : "NAO"} | habilitados=${item.enabledDebtsCount} | desabilitados=${item.disabledDebtsCount} | HTML=${item.htmlCaptured ? "SIM" : "NAO"} | PDF=${item.pdfCaptured ? "SIM" : "NAO"} | status=${item.batchStatus}${item.failedReason ? ` | falha=${item.failedReason}` : ""}`),
    "",
    `Quais inscricoes falharam e por que? ${results.filter((item) => item.batchStatus.startsWith("FAILED_") || item.batchStatus === "MUNICIPAL_TEMPORARY_FAILURE").map((item) => `${item.municipalRegistration}=${item.batchStatus}`).join(", ") || "nenhuma"}`,
    `Pode iniciar lote completo? ${summary.canStartFullBatch ? "SIM" : "NAO"}`,
    "",
    "## Observacoes",
    "",
    "- O runner local do WorkerModule permaneceu bloqueado por autenticacao Prisma no host, entao este lote foi executado pelo bootstrap direto do provider.",
    "- Por esse motivo, a persistencia no banco desta rodada nao foi atualizada por este runner."
  ].join("\n");
}

async function analyzeDebtEligibility(htmlPath) {
  if (!htmlPath || !fsSync.existsSync(htmlPath)) {
    return { enabledCount: 0, disabledCount: 0, totalCheckboxes: 0 };
  }
  const html = await fs.readFile(htmlPath, "utf8");
  const checkboxes = Array.from(html.matchAll(/<input[^>]+type="checkbox"[^>]*>/gi)).map((match) => match[0]);
  const disabledCount = checkboxes.filter((value) => /\sdisabled(?:=|>|\s)/i.test(value)).length;
  return {
    totalCheckboxes: checkboxes.length,
    enabledCount: Math.max(0, checkboxes.length - disabledCount),
    disabledCount
  };
}

function extractOfficialDuamKey(runtimeState, providerResult) {
  const metadataKey = normalizeNullableString(providerResult?.metadata?.duamKey);
  if (metadataKey) {
    return metadataKey;
  }
  for (const item of [...runtimeState.protocolSteps].reverse()) {
    const metadata = ensureObject(item.metadata);
    const direct = normalizeNullableString(metadata.duamKey);
    if (direct && direct !== "pending") {
      return direct;
    }
    const finalUrl = normalizeNullableString(metadata.finalUrl);
    const fromUrl = extractDuamKeyFromUrl(finalUrl);
    if (fromUrl) {
      return fromUrl;
    }
  }
  return null;
}

function extractDuamKeyFromUrl(url) {
  const normalized = normalizeNullableString(url);
  if (!normalized) {
    return null;
  }
  try {
    return new URL(normalized).searchParams.get("chave");
  } catch {
    return null;
  }
}

function extractMunicipalDiagnostics(runtimeState, providerError) {
  const responseTrace = [...runtimeState.traces].reverse().find((trace) => String(trace.requestUrl || "").includes("DataActionConsultaDebitos"));
  const responsePayload = parseResponsePreview(responseTrace?.responseBodyPreview);
  const data = ensureObject(responsePayload?.data);
  const dadosDebitos = ensureObject(data.DadosDebitos);
  const message = normalizeNullableString(data.Mensagem || dadosDebitos.Mensagem || providerError?.message || providerError);
  return {
    message,
    classification: message && /estamos tendo dificuldades em obter a listagem de debitos/i.test(stripAccents(message))
      ? "MUNICIPAL_TEMPORARY_FAILURE"
      : null,
    source: responseTrace?.requestUrl || null,
    shouldPersist: Boolean(message && /estamos tendo dificuldades/i.test(stripAccents(message)))
  };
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
    selectedDate: normalizeNullableString(stepMeta.selectedDueDate || eventMeta.selectedValue || eventMeta.selectedDate)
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
  return {
    validated: Boolean(trace),
    success: validation?.Success === true
  };
}

function findLatestDebtTrace(runtimeState) {
  return [...runtimeState.traces].reverse().find((item) => String(item.requestUrl || "").includes("DataActionConsultaDebitos")) || null;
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

function parseResponsePreview(value) {
  const raw = normalizeNullableString(value);
  if (!raw) {
    return null;
  }
  const startIndex = raw.indexOf("{");
  if (startIndex === -1) {
    return null;
  }
  try {
    return JSON.parse(raw.slice(startIndex));
  } catch {
    return null;
  }
}

function sanitizeWindowsFolderName(value) {
  const sanitized = String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\.+$/g, "")
    .slice(0, 80)
    .replace(/\s/g, "_");
  return sanitized || "sem_nome";
}

async function copyDirectory(sourceDir, targetDir) {
  await fs.mkdir(targetDir, { recursive: true });
  const entries = await fs.readdir(sourceDir, { withFileTypes: true });
  for (const entry of entries) {
    const sourcePath = path.join(sourceDir, entry.name);
    const targetPath = path.join(targetDir, entry.name);
    if (entry.isDirectory()) {
      await copyDirectory(sourcePath, targetPath);
    } else {
      await fs.copyFile(sourcePath, targetPath);
    }
  }
}

function fileIfExists(filePath) {
  return filePath && fsSync.existsSync(filePath) ? filePath : null;
}

function normalizeEnv() {
  process.env.GOIANIA_FLOW_MODE = "portaltributos";
  process.env.GOIANIA_CAPTCHA_MODE = "automatic";
  process.env.CAPTCHA_PROVIDER_PRIMARY = process.env.CAPTCHA_PROVIDER_PRIMARY || "2captcha";
  process.env.CAPTCHA_PROVIDER_FALLBACK = process.env.CAPTCHA_PROVIDER_FALLBACK || "nopecha_extension";
  process.env.CAPTCHA_PROVIDER_FAILOVER_ENABLED = process.env.CAPTCHA_PROVIDER_FAILOVER_ENABLED || "true";
  process.env.GOIANIA_ALLOW_REAL_EMISSION = "true";
  process.env.GOIANIA_ALLOW_REAL_PDF_CAPTURE = "true";
  process.env.GOIANIA_DUE_DATE_MODE = "real_execution";
  process.env.GOIANIA_ALLOW_LOCAL_DUE_DATE_FALLBACK = "false";
  process.env.SAFE_RECON_MODE = "false";
  process.env.SAFE_PDF_MODE = "false";
  process.env.SAFE_EMISSION_GUARD = process.env.SAFE_EMISSION_GUARD || "true";
  process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
    || "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
}

function getBrazilDateStamp() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(new Date());
  const map = Object.fromEntries(parts.filter((part) => part.type !== "literal").map((part) => [part.type, part.value]));
  return `${map.year}-${map.month}-${map.day}`;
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

function csvEscape(value) {
  const text = String(value ?? "");
  if (!/[",\n]/.test(text)) {
    return text;
  }
  return `"${text.replace(/"/g, "\"\"")}"`;
}

function ensureObject(value) {
  return value && typeof value === "object" ? value : {};
}

function normalizeNullableString(value) {
  const normalized = String(value ?? "").trim();
  return normalized || null;
}

function normalizeStringArray(values) {
  const result = [];
  const seen = new Set();
  for (const value of values || []) {
    const normalized = normalizeNullableString(value);
    if (!normalized || seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    result.push(normalized);
  }
  return result;
}

function stripAccents(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function sanitizeFileName(fileName) {
  return path.basename(fileName).replace(/[^a-zA-Z0-9._-]/g, "_");
}

function maskSensitive(value) {
  if (Array.isArray(value)) {
    return value.map((item) => maskSensitive(item));
  }
  if (!value || typeof value !== "object") {
    return value;
  }
  const cloned = {};
  for (const [key, current] of Object.entries(value)) {
    const lower = key.toLowerCase();
    if (lower.includes("cookie") || lower.includes("authorization") || lower.includes("token") || lower.includes("secret") || lower.includes("apikey")) {
      cloned[key] = "***";
    } else {
      cloned[key] = maskSensitive(current);
    }
  }
  return cloned;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
