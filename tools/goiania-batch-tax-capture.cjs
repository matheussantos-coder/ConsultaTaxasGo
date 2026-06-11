const fs = require("node:fs/promises");
const fsSync = require("node:fs");
const path = require("node:path");
const { createRequire } = require("node:module");
const { randomUUID, createHash } = require("node:crypto");

const requireFromWorker = createRequire(path.resolve(process.cwd(), "apps", "fiscal-worker", "package.json"));
const requireFromGoiania = createRequire(path.resolve(process.cwd(), "providers", "goiania", "package.json"));
requireFromWorker("reflect-metadata");

const HOST_DATABASE_URL = process.env.FASE19_DATABASE_URL || process.env.HOST_DATABASE_URL || process.env.DATABASE_URL || "";
const HOST_REDIS_URL = process.env.FASE19_REDIS_URL || process.env.HOST_REDIS_URL || process.env.REDIS_URL || "";
const DEFAULT_INPUT_PATH = path.resolve(process.cwd(), "storage", "input", "goiania-inscricoes-lote-pdf-normalizado.txt");
const DEFAULT_BATCH_DELAY_MS = 5000;
const DEFAULT_BATCH_MAX_RETRIES = 1;
const DEFAULT_BATCH_CONCURRENCY = 1;
const DEFAULT_STOP_ON_FATAL = false;
const STORAGE_ROOT = path.resolve(process.cwd(), "storage", "taxas-goiania");
const CONSOLIDATED_OUTPUT_FILES = [
  "resultado.json",
  "resultado.csv",
  "sucessos-com-pdf.txt",
  "sucessos-com-html-sem-pdf.txt",
  "sem-debitos.txt",
  "falhas-reprocessar.txt",
  "RELATORIO_LOTE_COMPLETO_GOIANIA_PDF.md",
  "checkpoint.json"
];

async function main() {
  loadDotEnv(path.resolve(process.cwd(), ".env"));
  normalizeHostRuntimeEnv();

  const args = parseArgs(process.argv.slice(2));
  const inputPath = path.resolve(process.cwd(), args.input || DEFAULT_INPUT_PATH);
  const registrations = await readRegistrations(inputPath);
  if (!registrations.length) {
    throw new Error(`Nenhuma inscricao encontrada em ${inputPath}`);
  }

  const batchDate = getBrazilDateStamp();
  const batchRoot = path.join(STORAGE_ROOT, batchDate);
  const config = {
    inputPath,
    batchDate,
    batchRoot,
    concurrency: Math.max(1, Number(process.env.GOIANIA_BATCH_CONCURRENCY || DEFAULT_BATCH_CONCURRENCY)),
    delayMs: Math.max(0, Number(process.env.GOIANIA_BATCH_DELAY_MS || DEFAULT_BATCH_DELAY_MS)),
    maxRetries: Math.max(0, Number(process.env.GOIANIA_BATCH_MAX_RETRIES || DEFAULT_BATCH_MAX_RETRIES)),
    stopOnFatal: parseBoolean(process.env.GOIANIA_BATCH_STOP_ON_FATAL, DEFAULT_STOP_ON_FATAL),
    forceReprocess: args.force || parseBoolean(process.env.GOIANIA_BATCH_FORCE_REPROCESS, false),
    registrations
  };

  if (config.concurrency !== 1) {
    console.warn(`[goiania-batch] GOIANIA_BATCH_CONCURRENCY=${config.concurrency} solicitado; usando 1 para evitar flood no portal.`);
    config.concurrency = 1;
  }

  await fs.mkdir(batchRoot, { recursive: true });
  await backupConsolidatedOutputs(batchRoot);

  const exportedIndex = await buildExportedFingerprintIndex(STORAGE_ROOT);
  const { NestFactory } = requireFromWorker("@nestjs/core");
  const { PayloadType } = requireFromWorker("@prisma/client");
  const { WorkerModule } = require(path.resolve(process.cwd(), "apps", "fiscal-worker", "dist", "worker.module.js"));
  const { PrismaService } = require(path.resolve(process.cwd(), "apps", "fiscal-worker", "dist", "services", "prisma.service.js"));
  const { ConsultationExecutionService } = require(path.resolve(process.cwd(), "apps", "fiscal-worker", "dist", "services", "execution", "consultation-execution.service.js"));
  const { RawPayloadPersistenceService } = require(path.resolve(process.cwd(), "apps", "fiscal-worker", "dist", "services", "persistence", "raw-payload-persistence.service.js"));

  let app;
  try {
    app = await NestFactory.createApplicationContext(WorkerModule, { logger: false });
    const prisma = app.get(PrismaService);
    const executor = app.get(ConsultationExecutionService);
    const rawPayloadPersistence = app.get(RawPayloadPersistenceService);
    const seeded = await ensureSeedData(prisma);
    const results = [];
    const startedAt = Date.now();
    const pauseTracker = createPauseTracker();
    let paused = false;
    let pauseReason = null;

    for (let index = 0; index < registrations.length; index += 1) {
      const municipalRegistration = registrations[index];
      const itemStartedAt = Date.now();
      const existingBatchMetadata = await readBatchMetadataIfAny(batchRoot, municipalRegistration);
      if (!config.forceReprocess && existingBatchMetadata && isSuccessfulOperationalStatus(existingBatchMetadata.batchStatus)) {
        const skipped = {
          municipalRegistration,
          consultationId: existingBatchMetadata.consultationId || null,
          consultationStatus: existingBatchMetadata.consultationStatus || null,
          batchStatus: "SKIPPED_ALREADY_CAPTURED",
          ownerName: existingBatchMetadata.ownerName || null,
          selectedDueDate: existingBatchMetadata.selectedDueDate || null,
          debtsCount: Number(existingBatchMetadata.debtsCount || 0),
          htmlCaptured: Boolean(existingBatchMetadata.files?.consultaHtml),
          pdfCaptured: Boolean(existingBatchMetadata.files?.duamPdf),
          duamKeys: normalizeStringArray(existingBatchMetadata.duamKeys),
          exportFolder: existingBatchMetadata.exportFolder || buildRegistrationFolderPath(batchRoot, municipalRegistration, existingBatchMetadata.ownerName),
          aliasFolder: existingBatchMetadata.aliasFolder || null,
          failedReason: null,
          reprocessRecommended: false,
          captchaSolved: Boolean(existingBatchMetadata.captchaSolved),
          captchaRequestId: normalizeNullableString(existingBatchMetadata.requestId),
          captchaLatencyMs: Number(existingBatchMetadata.captchaLatencyMs || 0) || null,
          captchaAttempts: Number(existingBatchMetadata.captchaAttempts || 0) || 0,
          captchaCost: existingBatchMetadata.captchaCost ?? null,
          captchaProvider: normalizeNullableString(existingBatchMetadata.captchaProvider),
          durationMs: 0,
          executionDurationMs: Number(existingBatchMetadata.executionDurationMs || 0)
        };
        results.push(skipped);
        await writeIncrementalOutputs({
          batchRoot,
          config,
          results,
          startedAt,
          pauseReason,
          paused
        });
        continue;
      }

      const requestPayload = buildRequestPayload(municipalRegistration);
      const taxpayer = await upsertTaxpayer(prisma, seeded.tenant.id, municipalRegistration);
      const consultation = await prisma.consultation.create({
        data: {
          tenantId: seeded.tenant.id,
          workspaceId: seeded.workspace.id,
          taxpayerId: taxpayer.id,
          providerId: seeded.provider.id,
          correlationId: `phase19-${randomUUID()}`,
          municipalRegistration,
          metadata: requestPayload.metadata
        }
      });

      await rawPayloadPersistence.persist({
        consultationId: consultation.id,
        tenantId: consultation.tenantId,
        providerId: consultation.providerId,
        payloadType: PayloadType.REQUEST,
        payloadJson: requestPayload
      });

      let latest = null;
      let technicalRetries = 0;
      do {
        await executor.execute(consultation.id);
        latest = await fetchConsultation(prisma, consultation.id);
        if (latest.status !== "RETRYING") {
          break;
        }
        technicalRetries += 1;
        if (technicalRetries > config.maxRetries) {
          await prisma.consultation.update({
            where: { id: consultation.id },
            data: {
              status: "FAILED",
              failedAt: new Date(),
              errorMessage: latest.errorMessage || `Retry tecnico excedido no lote (${config.maxRetries})`
            }
          });
          latest = await fetchConsultation(prisma, consultation.id);
          break;
        }
        await delay(config.delayMs);
      } while (technicalRetries <= config.maxRetries);

      const exported = await exportConsultationArtifacts({
        consultation: latest,
        batchRoot,
        exportedIndex,
        forceReprocess: config.forceReprocess
      });

      const batchStatus = classifyBatchStatus(latest, exported);
      await persistBatchStatus(exported, batchStatus);
      await persistBatchOperationalMetadata(prisma, latest, exported, batchStatus);
      const result = {
        municipalRegistration,
        consultationId: latest.id,
        consultationStatus: latest.status,
        batchStatus,
        ownerName: exported.ownerName,
        selectedDueDate: exported.selectedDueDate,
        requestId: exported.requestId,
        municipalMessage: exported.municipalDiagnostics.message,
        debtsCount: exported.debts.length,
        enabledDebtsCount: exported.debtEligibility.enabledCount,
        disabledDebtsCount: exported.debtEligibility.disabledCount,
        htmlCaptured: Boolean(exported.files.duamHtml),
        consultationHtmlCaptured: Boolean(exported.files.consultaHtml),
        pdfCaptured: Boolean(exported.files.duamPdf),
        pdfError: exported.pdfError,
        artifactType: exported.artifactType,
        duamKeys: exported.duamKeys,
        officialDuamKey: exported.officialDuamKey,
        localDuamKey: exported.localDuamKey,
        duamKeyMatches: exported.duamKeyMatches,
        exportFolder: exported.exportFolder,
        aliasFolder: exported.aliasFolder,
        failedReason: exported.errorMessage,
        reprocessRecommended: isReprocessRecommended(batchStatus),
        captchaSolved: exported.captchaSolved,
        captchaRequestId: exported.captchaMetrics.requestId,
        captchaLatencyMs: exported.captchaMetrics.latencyMs,
        captchaAttempts: exported.captchaMetrics.attempts,
        captchaCost: exported.captchaMetrics.cost,
        captchaProvider: exported.captchaMetrics.provider,
        durationMs: Date.now() - itemStartedAt,
        executionDurationMs: computeExecutionDurationMs(latest)
      };
      results.push(result);
      pauseReason = updatePauseTracker(pauseTracker, result);
      paused = Boolean(pauseReason);
      await writeIncrementalOutputs({
        batchRoot,
        config,
        results,
        startedAt,
        pauseReason,
        paused
      });

      if (index < registrations.length - 1) {
        await delay(config.delayMs);
      }

      if (paused || (config.stopOnFatal && isFatalBatchStatus(batchStatus))) {
        break;
      }
    }

    const summary = buildBatchSummary({
      results,
      config,
      elapsedMs: Date.now() - startedAt,
      paused,
      pauseReason
    });
    await writeBatchOutputs(batchRoot, summary, results);
    await writePhaseReport(summary);
    console.log(JSON.stringify({
      batchRoot,
      summary
    }, null, 2));
  } finally {
    if (app) {
      await app.close().catch(() => undefined);
    }
  }
}

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === "--input") {
      args.input = argv[index + 1];
      index += 1;
      continue;
    }
    if (token === "--force") {
      args.force = true;
    }
  }
  return args;
}

async function readRegistrations(inputPath) {
  const content = await fs.readFile(inputPath, "utf8");
  const seen = new Set();
  const registrations = [];
  for (const line of content.split(/\r?\n/)) {
    const raw = String(line || "").trim();
    if (!raw || raw.startsWith("#")) {
      continue;
    }
    const normalized = raw.replace(/\D/g, "");
    if (!normalized || seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    registrations.push(normalized);
  }
  return registrations;
}

async function ensureSeedData(prisma) {
  const tenant = await prisma.tenant.upsert({
    where: { slug: "phase19-mass" },
    update: { name: "Phase 19 Mass Tax Capture" },
    create: {
      slug: "phase19-mass",
      name: "Phase 19 Mass Tax Capture"
    }
  });

  const workspace = await prisma.workspace.upsert({
    where: {
      tenantId_slug: {
        tenantId: tenant.id,
        slug: "phase19-mass"
      }
    },
    update: { name: "Phase 19 Mass Tax Capture" },
    create: {
      tenantId: tenant.id,
      slug: "phase19-mass",
      name: "Phase 19 Mass Tax Capture"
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

  return { tenant, workspace, provider };
}

async function upsertTaxpayer(prisma, tenantId, municipalRegistration) {
  return prisma.taxpayer.upsert({
    where: {
      tenantId_document_documentType: {
        tenantId,
        document: municipalRegistration,
        documentType: "MUNICIPAL_REGISTRATION"
      }
    },
    update: {},
    create: {
      tenantId,
      document: municipalRegistration,
      documentType: "MUNICIPAL_REGISTRATION",
      name: municipalRegistration
    }
  });
}

function buildRequestPayload(municipalRegistration) {
  return {
    municipalRegistration,
    providerCode: "goiania",
    metadata: {
      goianiaFlowMode: "portaltributos",
      allowFinalEmission: true,
      allowRealPdfCapture: true,
      safeReconMode: false,
      safePdfMode: false,
      goianiaDueDateMode: "real_execution",
      allowLocalDueDateFallback: false
    }
  };
}

async function fetchConsultation(prisma, consultationId) {
  return prisma.consultation.findUniqueOrThrow({
    where: { id: consultationId },
    include: {
      provider: true,
      taxpayer: true,
      normalizedDebts: { orderBy: { createdAt: "asc" } },
      rawPayloads: { orderBy: { createdAt: "asc" } },
      executionEvents: { orderBy: { createdAt: "asc" } },
      captchaSolverAttempts: { orderBy: { createdAt: "asc" } },
      evidences: { orderBy: { createdAt: "asc" } },
      networkTraces: { orderBy: { createdAt: "asc" } },
      protocolSteps: { orderBy: { sequence: "asc" } },
      pdfInterceptions: { orderBy: { createdAt: "asc" } }
    }
  });
}

async function exportConsultationArtifacts(input) {
  const { consultation, batchRoot, exportedIndex, forceReprocess } = input;
  const metadata = toObject(consultation.metadata);
  const ownerName = extractOwnerName(consultation, metadata);
  const canonicalFolder = buildRegistrationFolderPath(batchRoot, consultation.municipalRegistration, ownerName);
  await fs.mkdir(path.join(canonicalFolder, "duam"), { recursive: true });
  await fs.mkdir(path.join(canonicalFolder, "traces"), { recursive: true });
  const municipalDiagnostics = extractMunicipalDiagnostics(consultation);

  const debts = consultation.normalizedDebts.map((debt) => ({
    id: debt.id,
    debtType: debt.debtType,
    debtYear: debt.debtYear,
    debtReference: debt.debtReference,
    principalAmount: formatDecimal(debt.principalAmount),
    penaltyAmount: formatDecimal(debt.penaltyAmount),
    interestAmount: formatDecimal(debt.interestAmount),
    totalAmount: formatDecimal(debt.totalAmount),
    dueDate: debt.dueDate ? debt.dueDate.toISOString() : null,
    sourceChecksum: debt.sourceChecksum || null,
    metadata: toObject(debt.metadata)
  }));

  const consultationHtmlEvidence = pickBestEvidence(consultation.evidences, [
    "HTML_DEBTS_PAGE",
    "HTML_RECON",
    "HTML_EMISSION_PAGE"
  ]);
  const consultationPngEvidence = pickBestEvidence(consultation.evidences, [
    "SCREENSHOT_DEBTS_PAGE",
    "SCREENSHOT_SUCCESS",
    "SCREENSHOT_RECON"
  ]);
  const duamHtmlEvidence = pickBestEvidence(consultation.evidences, ["HTML_DUAM_CAPTURED"]);
  const duamPdfEvidence = pickBestEvidence(consultation.evidences, ["PDF_CAPTURED"]);
  const duamPngEvidence = pickBestEvidence(consultation.evidences, ["SCREENSHOT_PDF", "SCREENSHOT_SUCCESS"]);

  const duamKeys = normalizeStringArray([
    metadata.duamKey,
    ...consultation.executionEvents
      .filter((event) => event.type === "DUAM_KEY_GENERATED")
      .map((event) => toObject(event.metadata).duamKey)
  ]);
  const primaryDuamKey = duamKeys[0] || "sem-chave";

  const files = {
    consultaHtml: await copyEvidenceTo(consultationHtmlEvidence, path.join(canonicalFolder, "consulta.html")),
    consultaPng: await copyEvidenceTo(consultationPngEvidence, path.join(canonicalFolder, "consulta.png")),
    duamHtml: await copyEvidenceTo(duamHtmlEvidence, path.join(canonicalFolder, "duam", `${primaryDuamKey}.html`)),
    duamPdf: await copyEvidenceTo(duamPdfEvidence, path.join(canonicalFolder, "duam", `${primaryDuamKey}.pdf`)),
    duamPng: await copyEvidenceTo(duamPngEvidence, path.join(canonicalFolder, "duam", `${primaryDuamKey}.png`))
  };
  let pdfError = extractPdfError(consultation, metadata);
  if (!files.duamPdf && files.duamHtml) {
    const offlinePdf = await generatePdfFromSavedHtml(files.duamHtml, path.join(canonicalFolder, "duam", `${primaryDuamKey}.pdf`));
    if (offlinePdf.ok) {
      files.duamPdf = offlinePdf.pdfPath;
      pdfError = null;
    } else {
      pdfError = offlinePdf.error || pdfError || "HTML_DUAM_CAPTURED_PDF_GENERATION_FAILED";
    }
  }

  const networkPath = path.join(canonicalFolder, "traces", "network.json");
  const protocolPath = path.join(canonicalFolder, "traces", "protocol.json");
  const emissionNetworkPath = path.join(canonicalFolder, "traces", "emission-network.json");
  const emissionProtocolPath = path.join(canonicalFolder, "traces", "emission-protocol.json");
  await fs.writeFile(networkPath, JSON.stringify(maskSensitive(consultation.networkTraces), null, 2), "utf8");
  await fs.writeFile(protocolPath, JSON.stringify(maskSensitive(consultation.protocolSteps), null, 2), "utf8");
  await fs.writeFile(emissionNetworkPath, JSON.stringify(maskSensitive(extractEmissionNetworkTraces(consultation)), null, 2), "utf8");
  await fs.writeFile(emissionProtocolPath, JSON.stringify(maskSensitive(extractEmissionProtocolSteps(consultation)), null, 2), "utf8");

  const debtEligibility = await analyzeDebtEligibility(files.consultaHtml);
  const officialDuamKey = extractOfficialDuamKey(consultation);
  const localDuamKey = normalizeNullableString(metadata.duamKey) || officialDuamKey;
  const duamKeyMatches = Boolean(officialDuamKey && localDuamKey && officialDuamKey === localDuamKey);

  const duplicateFingerprints = normalizeStringArray(metadata.operationalFingerprints)
    .filter((value) => !forceReprocess && exportedIndex.hashes.has(value));
  const pdfChecksum = files.duamPdf ? await sha256File(files.duamPdf) : null;
  const captchaSolved = consultation.executionEvents.some((event) =>
    ["CAPTCHA_VALIDATION_SUCCEEDED", "CAPTCHA_VALIDATION_SUCCESS", "NOPECHA_EXTENSION_TOKEN_DETECTED"].includes(event.type)
  );
  const captchaMetrics = extractCaptchaMetrics(consultation);
  const requestId = captchaMetrics.requestId;
  const exportMetadata = {
    consultationId: consultation.id,
    municipalRegistration: consultation.municipalRegistration,
    ownerName,
    selectedDueDate: extractSelectedDueDate(consultation, metadata),
    debtsCount: debts.length,
    consultationStatus: consultation.status,
    batchStatus: null,
    exportFolder: canonicalFolder,
    aliasFolder: null,
    files: {
      consultaHtml: files.consultaHtml,
      consultaPng: files.consultaPng,
        duamHtml: files.duamHtml,
        duamPdf: files.duamPdf,
        duamPng: files.duamPng,
        networkJson: networkPath,
        protocolJson: protocolPath,
        emissionNetworkJson: emissionNetworkPath,
        emissionProtocolJson: emissionProtocolPath
      },
      duamKeys,
    officialDuamKey,
    localDuamKey,
    duamKeyMatches,
    duamPdfChecksum: pdfChecksum,
    artifactType: files.duamPdf ? "PDF" : (files.duamHtml ? "HTML" : null),
    duamFinalArtifactType: normalizeNullableString(metadata.duamFinalArtifactType) || (files.duamPdf ? "PDF" : (files.duamHtml ? "HTML" : null)),
    duamHtmlPath: files.duamHtml,
    duamPdfPath: files.duamPdf,
    pdfError,
    operationalFingerprintHash: normalizeNullableString(metadata.operationalFingerprintHash),
    operationalFingerprints: normalizeStringArray(metadata.operationalFingerprints),
    duplicateFingerprints,
    errorMessage: consultation.errorMessage || null,
    municipalMessage: municipalDiagnostics.message,
    municipalClassification: municipalDiagnostics.classification,
    municipalSource: municipalDiagnostics.source,
    requestId,
    captchaProvider: captchaMetrics.provider,
    captchaLatencyMs: captchaMetrics.latencyMs,
    captchaAttempts: captchaMetrics.attempts,
    captchaCost: captchaMetrics.cost,
    retryCount: consultation.retryCount,
    maxRetries: consultation.maxRetries,
    captchaSolved,
    debtEligibility,
    executionDurationMs: computeExecutionDurationMs(consultation),
    generatedAt: new Date().toISOString()
  };

  const metadataPath = path.join(canonicalFolder, "metadata.json");
  const debtsPath = path.join(canonicalFolder, "debitos.json");
  await fs.writeFile(debtsPath, JSON.stringify(debts, null, 2), "utf8");
  if (municipalDiagnostics.shouldPersist) {
    await fs.writeFile(
      path.join(canonicalFolder, "municipal-error.json"),
      JSON.stringify({
        consultationId: consultation.id,
        municipalRegistration: consultation.municipalRegistration,
        classification: municipalDiagnostics.classification,
        message: municipalDiagnostics.message,
        source: municipalDiagnostics.source,
        responseStatus: municipalDiagnostics.responseStatus,
        responseUrl: municipalDiagnostics.responseUrl,
        generatedAt: new Date().toISOString()
      }, null, 2),
      "utf8"
    );
  }
  await fs.writeFile(metadataPath, JSON.stringify(exportMetadata, null, 2), "utf8");

  const aliasFolder = null;
  exportMetadata.aliasFolder = aliasFolder;
  await fs.writeFile(metadataPath, JSON.stringify(exportMetadata, null, 2), "utf8");

  if (exportMetadata.operationalFingerprintHash) {
    exportedIndex.hashes.add(exportMetadata.operationalFingerprintHash);
  }
  for (const fingerprint of exportMetadata.operationalFingerprints) {
    exportedIndex.hashes.add(fingerprint);
  }

  return {
    ownerName,
    selectedDueDate: exportMetadata.selectedDueDate,
    debts,
    files,
    duamKeys,
    exportFolder: canonicalFolder,
    aliasFolder,
    metadataPath,
    errorMessage: exportMetadata.errorMessage,
    captchaSolved,
    duplicateFingerprints,
    municipalDiagnostics,
    requestId,
    captchaMetrics,
    artifactType: exportMetadata.artifactType,
    pdfError,
    debtEligibility,
    officialDuamKey,
    localDuamKey,
    duamKeyMatches,
    operationalFingerprintHash: exportMetadata.operationalFingerprintHash
  };
}

async function persistBatchStatus(exported, batchStatus) {
  const filesToUpdate = [exported.metadataPath];
  if (exported.aliasFolder) {
    filesToUpdate.push(path.join(exported.aliasFolder, "metadata.json"));
  }
  for (const filePath of filesToUpdate) {
    if (!filePath || !fsSync.existsSync(filePath)) {
      continue;
    }
    const metadata = JSON.parse(await fs.readFile(filePath, "utf8"));
    metadata.batchStatus = batchStatus;
    await fs.writeFile(filePath, JSON.stringify(metadata, null, 2), "utf8");
  }
}

function classifyBatchStatus(consultation, exported) {
  if (exported.duplicateFingerprints.length) {
    return "SKIPPED_ALREADY_CAPTURED";
  }
  const municipalClassification = exported.municipalDiagnostics.classification;
  if (consultation.status === "SUCCESS" || consultation.status === "PARTIAL_SUCCESS") {
    if (municipalClassification === "MUNICIPAL_TEMPORARY_FAILURE") {
      return "MUNICIPAL_TEMPORARY_FAILURE";
    }
    if (!exported.debts.length) {
      return "SUCCESS_NO_DEBTS_CONFIRMED";
    }
    if (exported.files.duamPdf) {
      return "SUCCESS_PDF_DUAM_CAPTURED";
    }
    if (exported.files.duamHtml) {
      return "SUCCESS_HTML_DUAM_CAPTURED_PDF_FAILED";
    }
    if (exported.debtEligibility.enabledCount === 0) {
      return "SUCCESS_WITH_DEBTS_NOT_EMISSIBLE";
    }
    if (exported.officialDuamKey || exported.localDuamKey || hasScarrTrace(consultation)) {
      return "FAILED_SCARR";
    }
    return "FAILED_EMISSION";
  }

  if (municipalClassification === "MUNICIPAL_TEMPORARY_FAILURE") {
    return "MUNICIPAL_TEMPORARY_FAILURE";
  }
  if (exported.files.duamHtml && !exported.files.duamPdf) {
    return "FAILED_PDF_GENERATION";
  }
  if (consultation.status === "TIMEOUT") {
    return "FAILED_TIMEOUT_CONFIRMED";
  }
  const failureCategory = getFailureCategory(consultation);
  if (failureCategory === "CAPTCHA_REQUIRED") {
    return "FAILED_CAPTCHA";
  }
  if (failureCategory === "SESSION_EXPIRED") {
    return "FAILED_SESSION";
  }
  if (failureCategory === "TIMEOUT") {
    return "FAILED_TIMEOUT_CONFIRMED";
  }
  if (failureCategory === "DUE_DATE_REQUIRED" || failureCategory === "DUE_DATE_EMPTY") {
    return "FAILED_DUE_DATE";
  }
  if (failureCategory === "EMISSION") {
    return "FAILED_EMISSION";
  }
  return "FAILED_UNKNOWN";
}

function getFailureCategory(consultation) {
  const failureEvent = [...consultation.executionEvents].reverse().find((event) => event.type === "CONSULTATION_FAILED");
  const failureMetadata = toObject(failureEvent?.metadata);
  const category = normalizeNullableString(failureMetadata.category);
  if (category) {
    return category;
  }

  const normalizedError = stripAccents(consultation.errorMessage);
  if (
    /timeout \d+ms exceeded/.test(normalizedError)
    || normalizedError.includes("waiting for fonts to load")
    || normalizedError.includes("page.screenshot")
  ) {
    return "TIMEOUT";
  }

  if (consultation.executionEvents.some((event) => event.type === "DUE_DATE_OPTIONS_EMPTY")) {
    return "DUE_DATE_EMPTY";
  }
  if (consultation.executionEvents.some((event) => event.type === "DUE_DATE_REQUIRED_FROM_PORTAL")) {
    return "DUE_DATE_REQUIRED";
  }
  if (consultation.executionEvents.some((event) => event.type === "EMISSION_REQUEST_CAPTURED")) {
    return "EMISSION";
  }
  return "UNKNOWN";
}

function buildBatchSummary(input) {
  const { results, config, elapsedMs, paused, pauseReason } = input;
  const consulted = results.filter((item) => item.batchStatus !== "SKIPPED_ALREADY_CAPTURED");
  const skipped = results.filter((item) => item.batchStatus === "SKIPPED_ALREADY_CAPTURED");
  const failures = results.filter((item) => item.batchStatus.startsWith("FAILED_"));
  const noDebts = results.filter((item) => item.batchStatus === "SUCCESS_NO_DEBTS_CONFIRMED");
  const notEmissible = results.filter((item) => item.batchStatus === "SUCCESS_WITH_DEBTS_NOT_EMISSIBLE");
  const htmlWithoutPdf = results.filter((item) => item.batchStatus === "SUCCESS_HTML_DUAM_CAPTURED_PDF_FAILED");
  const municipalTemporaryFailures = results.filter((item) => item.batchStatus === "MUNICIPAL_TEMPORARY_FAILURE");
  const htmlCaptured = results.filter((item) => item.htmlCaptured);
  const pdfCaptured = results.filter((item) => item.pdfCaptured);
  const withDebts = results.filter((item) =>
    ["SUCCESS_HTML_DUAM_CAPTURED_PDF_FAILED", "SUCCESS_PDF_DUAM_CAPTURED", "SUCCESS_WITH_DEBTS_NOT_EMISSIBLE"].includes(item.batchStatus)
  );
  const duamCaptured = results.filter((item) => item.duamKeys.length || item.htmlCaptured || item.pdfCaptured);
  const failedCaptcha = results.filter((item) => item.batchStatus === "FAILED_CAPTCHA");
  const avgMs = consulted.length
    ? Math.round(consulted.reduce((sum, item) => sum + item.durationMs, 0) / consulted.length)
    : 0;
  const captchaConsumed = consulted.filter((item) => item.captchaRequestId || item.captchaSolved);
  const avgCaptchaMs = captchaConsumed.length
    ? Math.round(captchaConsumed.reduce((sum, item) => sum + Number(item.captchaLatencyMs || 0), 0) / captchaConsumed.length)
    : 0;
  const totalCaptchaCost = captchaConsumed.reduce((sum, item) => sum + Number(item.captchaCost || 0), 0);

  return {
    batchDate: config.batchDate,
    inputPath: config.inputPath,
    batchRoot: config.batchRoot,
    totalRegistrations: config.registrations.length,
    totalProcessed: consulted.length,
    totalConsulted: consulted.length,
    totalSkippedAlreadyCaptured: skipped.length,
    totalWithDebts: withDebts.length,
    totalWithoutDebtsConfirmed: noDebts.length,
    totalWithDebtsNotEmissible: notEmissible.length,
    totalMunicipalTemporaryFailure: municipalTemporaryFailures.length,
    totalHtmlCaptured: htmlCaptured.length,
    totalHtmlWithoutPdf: htmlWithoutPdf.length,
    totalPdfCaptured: pdfCaptured.length,
    totalFailures: failures.length,
    totalFailedCaptcha: failedCaptcha.length,
    failureRegistrations: failures.map((item) => ({
      municipalRegistration: item.municipalRegistration,
      batchStatus: item.batchStatus,
      reason: item.failedReason
    })),
    reprocessRegistrations: results
      .filter((item) => item.reprocessRecommended)
      .map((item) => item.municipalRegistration),
    averageDurationMs: avgMs,
    averageDurationHuman: `${(avgMs / 1000).toFixed(1)}s`,
    totalCaptchasConsumed: captchaConsumed.length,
    averageCaptchaMs: avgCaptchaMs,
    averageCaptchaHuman: `${(avgCaptchaMs / 1000).toFixed(1)}s`,
    totalCaptchaCostEstimated: Number(totalCaptchaCost.toFixed(5)),
    captchaSolvedCount: results.filter((item) => item.captchaSolved).length,
    generatedFolders: results
      .map((item) => item.exportFolder)
      .filter(Boolean),
    totalElapsedMs: elapsedMs,
    noDebtsRegistrations: noDebts.map((item) => item.municipalRegistration),
    municipalTemporaryFailureRegistrations: municipalTemporaryFailures.map((item) => item.municipalRegistration),
    duamCapturedRegistrations: duamCaptured.map((item) => item.municipalRegistration),
    resultsWithDebts: withDebts.map((item) => item.municipalRegistration),
    resultsWithHtml: htmlCaptured.map((item) => item.municipalRegistration),
    resultsWithHtmlWithoutPdf: htmlWithoutPdf.map((item) => item.municipalRegistration),
    resultsWithPdf: pdfCaptured.map((item) => item.municipalRegistration),
    pdfAutomaticImplemented: pdfCaptured.length > 0,
    registration5211476GeneratedPdf: results.some((item) =>
      item.municipalRegistration === "5211476" && item.batchStatus === "SUCCESS_PDF_DUAM_CAPTURED"
    ),
    perRegistrationLines: results.map((item) =>
      `- ${item.municipalRegistration}: 2Captcha=${item.captchaSolved ? "SIM" : "NAO"} | debitos=${item.debtsCount > 0 ? "SIM" : "NAO"} | habilitados=${item.enabledDebtsCount ?? 0} | desabilitados=${item.disabledDebtsCount ?? 0} | html=${item.htmlCaptured ? "SIM" : "NAO"} | pdf=${item.pdfCaptured ? "SIM" : "NAO"} | status=${item.batchStatus}${item.pdfError ? ` | pdfError=${item.pdfError}` : ""}${item.failedReason ? ` | falha=${item.failedReason}` : ""}`,
    ),
    canStartFullBatch: failures.length === 0
      && municipalTemporaryFailures.length === 0
      && htmlWithoutPdf.length === 0
      && pdfCaptured.length > 0
      && (
        noDebts.length > 0 || notEmissible.length > 0 || pdfCaptured.length > 0
      ),
    smallBatchPassed: results.some((item) =>
      item.municipalRegistration === "5211476" && item.batchStatus === "SUCCESS_PDF_DUAM_CAPTURED"
    ) && results.some((item) =>
      item.municipalRegistration === "5903531" && item.batchStatus === "SUCCESS_NO_DEBTS_CONFIRMED"
    ) && results.some((item) =>
      item.municipalRegistration === "5776686" && [
        "SUCCESS_NO_DEBTS_CONFIRMED",
        "SUCCESS_WITH_DEBTS_NOT_EMISSIBLE",
        "MUNICIPAL_TEMPORARY_FAILURE",
        "FAILED_SCARR",
        "FAILED_EMISSION",
        "FAILED_TIMEOUT_CONFIRMED"
      ].includes(item.batchStatus)
    ),
    nextStepRecommendation: municipalTemporaryFailures.length
      ? "Repetir apenas as inscricoes com falha municipal temporaria em nova janela operacional antes do lote completo."
      : failures.length || htmlWithoutPdf.length
        ? "Nao iniciar lote completo antes de corrigir as falhas remanescentes do lote pequeno."
        : "Prosseguir com o lote completo mantendo concorrencia 1 e atrasos atuais.",
    paused: Boolean(paused),
    pauseReason: pauseReason || null,
    loteConcluido: !paused && results.length >= config.registrations.length
  };
}

async function analyzeDebtEligibility(consultaHtmlPath) {
  if (!consultaHtmlPath || !fsSync.existsSync(consultaHtmlPath)) {
    return {
      totalCheckboxes: 0,
      enabledCount: 0,
      disabledCount: 0
    };
  }

  const html = await fs.readFile(consultaHtmlPath, "utf8");
  const checkboxMatches = Array.from(html.matchAll(/<input[^>]+type="checkbox"[^>]*>/gi)).map((match) => match[0]);
  const totalCheckboxes = checkboxMatches.length;
  const disabledCount = checkboxMatches.filter((value) => /\sdisabled(?:=|>|\s)/i.test(value)).length;
  const enabledCount = Math.max(0, totalCheckboxes - disabledCount);

  return {
    totalCheckboxes,
    enabledCount,
    disabledCount
  };
}

function extractEmissionNetworkTraces(consultation) {
  return consultation.networkTraces.filter((trace) =>
    /ServiceAPIConsultaDebito|SCARR32010S2|scarr32010s2/i.test(String(trace.requestUrl || ""))
  );
}

function extractEmissionProtocolSteps(consultation) {
  return consultation.protocolSteps.filter((step) => {
    if (String(step.stepKind || "").toUpperCase() === "EMISSION") {
      return true;
    }
    return /duam|emission|consulta-debito/i.test(String(step.stepKey || ""));
  });
}

function extractOfficialDuamKey(consultation) {
  for (const step of [...consultation.protocolSteps].reverse()) {
    const metadata = toObject(step.metadata);
    const direct = normalizeNullableString(metadata.duamKey);
    if (direct) {
      return direct;
    }
    const finalUrl = normalizeNullableString(metadata.finalUrl);
    const extracted = extractDuamKeyFromUrl(finalUrl);
    if (extracted) {
      return extracted;
    }
  }

  for (const evidence of [...consultation.evidences].reverse()) {
    const metadata = toObject(evidence.metadata);
    const direct = normalizeNullableString(metadata.duamKey);
    if (direct && direct !== "pending") {
      return direct;
    }
    const finalUrl = normalizeNullableString(metadata.finalUrl);
    const extracted = extractDuamKeyFromUrl(finalUrl);
    if (extracted) {
      return extracted;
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

function hasScarrTrace(consultation) {
  return consultation.networkTraces.some((trace) =>
    /SCARR32010S2|scarr32010s2/i.test(String(trace.requestUrl || ""))
  );
}

async function persistBatchOperationalMetadata(prisma, consultation, exported, batchStatus) {
  const currentMetadata = toObject(consultation.metadata);
  const nextMetadata = {
    ...currentMetadata,
    phase26Batch: {
      batchStatus,
      ownerName: exported.ownerName,
      selectedDueDate: exported.selectedDueDate,
      debtsCount: exported.debts.length,
      enabledDebtsCount: exported.debtEligibility.enabledCount,
      disabledDebtsCount: exported.debtEligibility.disabledCount,
      officialDuamKey: exported.officialDuamKey,
      localDuamKey: exported.localDuamKey,
      duamKeyMatches: exported.duamKeyMatches,
      artifactType: exported.artifactType,
      duamFinalArtifactType: exported.artifactType,
      duamHtmlPath: exported.files.duamHtml,
      duamPdfPath: exported.files.duamPdf,
      duamPngPath: exported.files.duamPng,
      pdfError: exported.pdfError,
      operationalFingerprintHash: exported.operationalFingerprintHash,
      captchaProvider: exported.captchaMetrics.provider,
      captchaLatencyMs: exported.captchaMetrics.latencyMs,
      captchaAttempts: exported.captchaMetrics.attempts,
      captchaCost: exported.captchaMetrics.cost,
      files: {
        consultaHtml: exported.files.consultaHtml,
        consultaPng: exported.files.consultaPng,
        duamHtml: exported.files.duamHtml,
        duamPdf: exported.files.duamPdf,
        duamPng: exported.files.duamPng
      },
      exportFolder: exported.exportFolder,
      aliasFolder: exported.aliasFolder,
      municipalMessage: exported.municipalDiagnostics.message,
      municipalClassification: exported.municipalDiagnostics.classification,
      requestId: exported.requestId,
      updatedAt: new Date().toISOString()
    }
  };

  await prisma.consultation.update({
    where: { id: consultation.id },
    data: {
      metadata: nextMetadata
    }
  });
}

async function writeBatchOutputs(batchRoot, summary, results) {
  const resultJsonPath = path.join(batchRoot, "resultado.json");
  const resultCsvPath = path.join(batchRoot, "resultado.csv");
  const reportPath = path.join(batchRoot, "RELATORIO_LOTE_COMPLETO_GOIANIA_PDF.md");
  const successPdfPath = path.join(batchRoot, "sucessos-com-pdf.txt");
  const successHtmlNoPdfPath = path.join(batchRoot, "sucessos-com-html-sem-pdf.txt");
  const noDebtsPath = path.join(batchRoot, "sem-debitos.txt");
  const retryPath = path.join(batchRoot, "falhas-reprocessar.txt");
  const checkpointPath = path.join(batchRoot, "checkpoint.json");

  await fs.writeFile(resultJsonPath, JSON.stringify({ summary, results }, null, 2), "utf8");
  await fs.writeFile(resultCsvPath, renderCsv(results), "utf8");
  await fs.writeFile(reportPath, renderBatchReport(summary, results), "utf8");
  await fs.writeFile(successPdfPath, `${summary.resultsWithPdf.join("\n")}${summary.resultsWithPdf.length ? "\n" : ""}`, "utf8");
  await fs.writeFile(successHtmlNoPdfPath, `${summary.resultsWithHtmlWithoutPdf.join("\n")}${summary.resultsWithHtmlWithoutPdf.length ? "\n" : ""}`, "utf8");
  await fs.writeFile(noDebtsPath, `${summary.noDebtsRegistrations.join("\n")}${summary.noDebtsRegistrations.length ? "\n" : ""}`, "utf8");
  await fs.writeFile(retryPath, `${summary.reprocessRegistrations.join("\n")}${summary.reprocessRegistrations.length ? "\n" : ""}`, "utf8");
  await fs.writeFile(checkpointPath, JSON.stringify({
    batchDate: summary.batchDate,
    totalRegistrations: summary.totalRegistrations,
    totalProcessed: summary.totalProcessed,
    totalSkippedAlreadyCaptured: summary.totalSkippedAlreadyCaptured,
    paused: summary.paused,
    pauseReason: summary.pauseReason,
    updatedAt: new Date().toISOString(),
    pendingRegistrations: results
      .filter((item) => item.reprocessRecommended)
      .map((item) => item.municipalRegistration)
  }, null, 2), "utf8");
}

async function writePhaseReport(summary) {
  const reportPath = path.resolve(process.cwd(), "RELATORIO_FASE_27_LOTE_COMPLETO_GOIANIA_PDF.md");
  const body = [
    "# RELATORIO_FASE_27_LOTE_COMPLETO_GOIANIA_PDF",
    "",
    `Total de inscricoes: ${summary.totalRegistrations}`,
    `Total processadas: ${summary.totalProcessed}`,
    `Total puladas por checkpoint: ${summary.totalSkippedAlreadyCaptured}`,
    `Total com PDF: ${summary.totalPdfCaptured}`,
    `Total com HTML sem PDF: ${summary.totalHtmlWithoutPdf}`,
    `Total sem debitos: ${summary.totalWithoutDebtsConfirmed}`,
    `Total falhas: ${summary.totalFailures + summary.totalMunicipalTemporaryFailure}`,
    `Total para reprocessar: ${summary.reprocessRegistrations.length}`,
    `Captchas consumidos: ${summary.totalCaptchasConsumed}`,
    `Tempo total: ${(summary.totalElapsedMs / 1000).toFixed(1)}s`,
    `Pode considerar o lote concluido? ${summary.loteConcluido ? "SIM" : "NAO"}`,
    "",
    `Data do lote: ${summary.batchDate}`,
    `Pasta base: ${summary.batchRoot}`,
    "",
    `Lote pausado automaticamente? ${summary.paused ? "SIM" : "NAO"}`,
    `Motivo da pausa: ${summary.pauseReason || "nenhum"}`,
    "",
    "## Resultado por inscricao",
    "",
    ...summary.perRegistrationLines,
    "",
    "## Resumo",
    "",
    `- Total de inscricoes: ${summary.totalRegistrations}`,
    `- Total processadas: ${summary.totalProcessed}`,
    `- Total puladas por checkpoint: ${summary.totalSkippedAlreadyCaptured}`,
    `- Total com debitos: ${summary.totalWithDebts}`,
    `- Total com debitos nao emissiveis: ${summary.totalWithDebtsNotEmissible}`,
    `- Total sem debitos confirmado: ${summary.totalWithoutDebtsConfirmed}`,
    `- Total com falha municipal temporaria: ${summary.totalMunicipalTemporaryFailure}`,
    `- Total com falha captcha: ${summary.totalFailedCaptcha}`,
    `- Total com HTML capturado: ${summary.totalHtmlCaptured}`,
    `- Total com HTML sem PDF: ${summary.totalHtmlWithoutPdf}`,
    `- Total com PDF capturado: ${summary.totalPdfCaptured}`,
    `- Total com falha: ${summary.totalFailures}`,
    `- Captchas consumidos: ${summary.totalCaptchasConsumed}`,
    `- Tempo medio por captcha: ${summary.averageCaptchaHuman}`,
    `- Custo estimado total captcha: ${summary.totalCaptchaCostEstimated}`,
    `- Tempo medio por consulta: ${summary.averageDurationHuman}`,
    `- Captchas resolvidos: ${summary.captchaSolvedCount}`,
    `- Pode considerar o lote concluido? ${summary.loteConcluido ? "SIM" : "NAO"}`
  ].join("\n");

  await fs.writeFile(reportPath, body, "utf8");
}

function renderCsv(results) {
  const header = [
    "inscricao",
    "consultationId",
    "consultationStatus",
    "batchStatus",
    "ownerName",
    "selectedDueDate",
    "requestId",
    "municipalMessage",
    "debtsCount",
    "enabledDebtsCount",
    "disabledDebtsCount",
    "htmlCaptured",
    "pdfCaptured",
    "pdfError",
    "artifactType",
    "captchaProvider",
    "captchaRequestId",
    "captchaLatencyMs",
    "captchaAttempts",
    "captchaCost",
    "duamKeys",
    "officialDuamKey",
    "localDuamKey",
    "duamKeyMatches",
    "exportFolder",
    "failedReason",
    "reprocessRecommended",
    "durationMs"
  ];
  const lines = [header.join(",")];
  for (const item of results) {
    lines.push([
      csvEscape(item.municipalRegistration),
      csvEscape(item.consultationId || ""),
      csvEscape(item.consultationStatus || ""),
      csvEscape(item.batchStatus),
      csvEscape(item.ownerName || ""),
      csvEscape(item.selectedDueDate || ""),
      csvEscape(item.requestId || ""),
      csvEscape(item.municipalMessage || ""),
      csvEscape(String(item.debtsCount)),
      csvEscape(String(item.enabledDebtsCount ?? 0)),
      csvEscape(String(item.disabledDebtsCount ?? 0)),
      csvEscape(String(item.htmlCaptured)),
      csvEscape(String(item.pdfCaptured)),
      csvEscape(item.pdfError || ""),
      csvEscape(item.artifactType || ""),
      csvEscape(item.captchaProvider || ""),
      csvEscape(item.captchaRequestId || ""),
      csvEscape(String(item.captchaLatencyMs ?? "")),
      csvEscape(String(item.captchaAttempts ?? "")),
      csvEscape(String(item.captchaCost ?? "")),
      csvEscape(item.duamKeys.join("|")),
      csvEscape(item.officialDuamKey || ""),
      csvEscape(item.localDuamKey || ""),
      csvEscape(String(Boolean(item.duamKeyMatches))),
      csvEscape(item.exportFolder || ""),
      csvEscape(item.failedReason || ""),
      csvEscape(String(item.reprocessRecommended)),
      csvEscape(String(item.durationMs))
    ].join(","));
  }
  return `${lines.join("\n")}\n`;
}

function renderBatchReport(summary, results) {
  return [
    "# RELATORIO LOTE COMPLETO GOIANIA PDF",
    "",
    `- Data do lote: ${summary.batchDate}`,
    `- Arquivo de entrada: ${summary.inputPath}`,
    `- Pasta base: ${summary.batchRoot}`,
    `- Total de inscricoes: ${summary.totalRegistrations}`,
    `- Total processadas: ${summary.totalProcessed}`,
    `- Total puladas por checkpoint: ${summary.totalSkippedAlreadyCaptured}`,
    `- Total com debitos: ${summary.totalWithDebts}`,
    `- Total com debitos nao emissiveis: ${summary.totalWithDebtsNotEmissible}`,
    `- Total sem debitos confirmado: ${summary.totalWithoutDebtsConfirmed}`,
    `- Total com falha municipal temporaria: ${summary.totalMunicipalTemporaryFailure}`,
    `- Total com falha captcha: ${summary.totalFailedCaptcha}`,
    `- Total com HTML capturado: ${summary.totalHtmlCaptured}`,
    `- Total com HTML sem PDF: ${summary.totalHtmlWithoutPdf}`,
    `- Total com PDF capturado: ${summary.totalPdfCaptured}`,
    `- Total com falha: ${summary.totalFailures}`,
    `- Captchas consumidos: ${summary.totalCaptchasConsumed}`,
    `- Tempo medio por captcha: ${summary.averageCaptchaHuman}`,
    `- Custo estimado total captcha: ${summary.totalCaptchaCostEstimated}`,
    `- Tempo medio por consulta: ${summary.averageDurationHuman}`,
    `- Quantidade de captchas resolvidos: ${summary.captchaSolvedCount}`,
    `- Lote pausado: ${summary.paused ? "SIM" : "NAO"}`,
    `- Motivo da pausa: ${summary.pauseReason || "nenhum"}`,
    "",
    "## Falhas",
    "",
    ...(summary.failureRegistrations.length
      ? summary.failureRegistrations.map((item) => `- ${item.municipalRegistration}: ${item.batchStatus} (${item.reason || "sem detalhe"})`)
      : ["- nenhuma"]),
    "",
    "## Mensagens Municipais",
    "",
    ...results.map((item) => `- ${item.municipalRegistration}: ${item.municipalMessage || "sem mensagem municipal"}`),
    "",
    "## Reprocessar",
    "",
    `- ${summary.reprocessRegistrations.join(", ") || "nenhuma"}`,
    "",
    "## Resultado por inscricao",
    "",
    ...results.map((item) =>
      `- ${item.municipalRegistration}: ${item.batchStatus} | debitos=${item.debtsCount} | habilitados=${item.enabledDebtsCount} | desabilitados=${item.disabledDebtsCount} | html=${item.htmlCaptured} | pdf=${item.pdfCaptured} | pdfError=${item.pdfError || "n/a"} | requestId=${item.requestId || "n/a"} | captchaRequestId=${item.captchaRequestId || "n/a"} | captchaMs=${item.captchaLatencyMs ?? "n/a"} | tentativas=${item.captchaAttempts ?? 0} | custo=${item.captchaCost ?? "n/a"} | pasta=${item.exportFolder}`
    ),
    ""
  ].join("\n");
}

async function buildExportedFingerprintIndex(storageRoot) {
  const hashes = new Set();
  if (!fsSync.existsSync(storageRoot)) {
    return { hashes };
  }

  const metadataFiles = [];
  await collectMetadataFiles(storageRoot, metadataFiles);
  for (const metadataFile of metadataFiles) {
    try {
      const raw = JSON.parse(await fs.readFile(metadataFile, "utf8"));
      for (const value of normalizeStringArray([
        raw.operationalFingerprintHash,
        ...(Array.isArray(raw.operationalFingerprints) ? raw.operationalFingerprints : [])
      ])) {
        hashes.add(value);
      }
    } catch {
      // ignore malformed historical metadata
    }
  }
  return { hashes };
}

async function collectMetadataFiles(root, collector) {
  const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const fullPath = path.join(root, entry.name);
    if (entry.isDirectory()) {
      await collectMetadataFiles(fullPath, collector);
      continue;
    }
    if (entry.isFile() && entry.name === "metadata.json") {
      collector.push(fullPath);
    }
  }
}

async function readBatchMetadataIfAny(batchRoot, municipalRegistration) {
  const entries = await fs.readdir(batchRoot, { withFileTypes: true }).catch(() => []);
  const candidates = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith(`${municipalRegistration}__`)) {
      continue;
    }
    const candidate = path.join(batchRoot, entry.name, "metadata.json");
    if (fsSync.existsSync(candidate)) {
      candidates.push(JSON.parse(await fs.readFile(candidate, "utf8")));
    }
  }
  if (!candidates.length) {
    return null;
  }
  return candidates.sort((left, right) => {
    const leftScore = metadataCheckpointScore(left);
    const rightScore = metadataCheckpointScore(right);
    if (leftScore !== rightScore) {
      return rightScore - leftScore;
    }
    const leftDate = new Date(left.generatedAt || left.updatedAt || 0).getTime();
    const rightDate = new Date(right.generatedAt || right.updatedAt || 0).getTime();
    return rightDate - leftDate;
  })[0];
}

function metadataCheckpointScore(metadata) {
  const status = String(metadata?.batchStatus || "");
  if (status === "SUCCESS_PDF_DUAM_CAPTURED") {
    return 100;
  }
  if (status === "SUCCESS_NO_DEBTS_CONFIRMED") {
    return 90;
  }
  if (status === "SUCCESS_WITH_DEBTS_NOT_EMISSIBLE") {
    return 80;
  }
  if (status === "SUCCESS_HTML_DUAM_CAPTURED_PDF_FAILED") {
    return 70;
  }
  if (status === "SKIPPED_ALREADY_CAPTURED") {
    return 60;
  }
  return 0;
}

function buildRegistrationFolderPath(batchRoot, municipalRegistration, ownerName) {
  const normalizedName = sanitizeWindowsFolderName(ownerName || municipalRegistration);
  return path.join(batchRoot, `${municipalRegistration}__${normalizedName}`);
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

async function copyEvidenceTo(evidence, targetPath) {
  if (!evidence?.filePath || !fsSync.existsSync(evidence.filePath)) {
    return null;
  }
  await fs.mkdir(path.dirname(targetPath), { recursive: true });
  await fs.copyFile(evidence.filePath, targetPath);
  return targetPath;
}

function pickBestEvidence(evidences, priorities) {
  for (const evidenceType of priorities) {
    const found = [...evidences].reverse().find((item) => item.evidenceType === evidenceType);
    if (found) {
      return found;
    }
  }
  return null;
}

async function copyDirectory(sourceDir, targetDir) {
  await fs.mkdir(targetDir, { recursive: true });
  const entries = await fs.readdir(sourceDir, { withFileTypes: true });
  for (const entry of entries) {
    const sourcePath = path.join(sourceDir, entry.name);
    const targetPath = path.join(targetDir, entry.name);
    if (entry.isDirectory()) {
      await copyDirectory(sourcePath, targetPath);
      continue;
    }
    await fs.copyFile(sourcePath, targetPath);
  }
}

async function generatePdfFromSavedHtml(htmlPath, pdfPath) {
  if (!htmlPath || !fsSync.existsSync(htmlPath)) {
    return {
      ok: false,
      pdfPath: null,
      error: "DUAM_HTML_NOT_FOUND_FOR_OFFLINE_PDF"
    };
  }

  let chromium;
  try {
    ({ chromium } = requireFromGoiania("playwright"));
  } catch (error) {
    return {
      ok: false,
      pdfPath: null,
      error: `PLAYWRIGHT_UNAVAILABLE:${error instanceof Error ? error.message : String(error)}`
    };
  }

  let browser;
  try {
    browser = await chromium.launch({
      headless: true,
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined
    });
    const page = await browser.newPage();
    const html = await fs.readFile(htmlPath, "utf8");
    await page.setContent(html, {
      waitUntil: "domcontentloaded"
    });
    const pdfBuffer = await page.pdf({
      format: "A4",
      printBackground: true
    });
    if (!Buffer.from(pdfBuffer).subarray(0, 4).equals(Buffer.from("%PDF"))) {
      return {
        ok: false,
        pdfPath: null,
        error: "OFFLINE_PDF_RENDER_RETURNED_NON_PDF_BUFFER"
      };
    }
    await fs.writeFile(pdfPath, pdfBuffer);
    const stat = await fs.stat(pdfPath);
    if (!stat.size) {
      return {
        ok: false,
        pdfPath: null,
        error: "OFFLINE_PDF_RENDER_CREATED_EMPTY_FILE"
      };
    }
    return {
      ok: true,
      pdfPath,
      error: null
    };
  } catch (error) {
    return {
      ok: false,
      pdfPath: null,
      error: `OFFLINE_PDF_RENDER_FAILED:${error instanceof Error ? error.message : String(error)}`
    };
  } finally {
    if (browser) {
      await browser.close().catch(() => undefined);
    }
  }
}

async function backupConsolidatedOutputs(batchRoot) {
  const existing = [];
  for (const fileName of CONSOLIDATED_OUTPUT_FILES) {
    const fullPath = path.join(batchRoot, fileName);
    if (fsSync.existsSync(fullPath)) {
      existing.push(fullPath);
    }
  }
  if (!existing.length) {
    return null;
  }

  const backupDir = path.join(batchRoot, "backups", new Date().toISOString().replace(/[:.]/g, "-"));
  await fs.mkdir(backupDir, { recursive: true });
  for (const sourcePath of existing) {
    await fs.copyFile(sourcePath, path.join(backupDir, path.basename(sourcePath)));
  }
  return backupDir;
}

async function writeIncrementalOutputs(input) {
  const summary = buildBatchSummary({
    results: input.results,
    config: input.config,
    elapsedMs: Date.now() - input.startedAt,
    paused: input.paused,
    pauseReason: input.pauseReason
  });
  await writeBatchOutputs(input.batchRoot, summary, input.results);
}

function createPauseTracker() {
  return {
    captchaFailures: 0,
    municipalFailures: 0,
    sessionFailures: 0,
    pdfFailures: 0,
    timeoutFailures: 0
  };
}

function updatePauseTracker(tracker, result) {
  const failureReason = String(result.failedReason || "");
  tracker.captchaFailures = result.batchStatus === "FAILED_CAPTCHA" ? tracker.captchaFailures + 1 : 0;
  tracker.municipalFailures = result.batchStatus === "MUNICIPAL_TEMPORARY_FAILURE" ? tracker.municipalFailures + 1 : 0;
  tracker.sessionFailures = result.batchStatus === "FAILED_SESSION" ? tracker.sessionFailures + 1 : 0;
  tracker.pdfFailures = ["FAILED_PDF_GENERATION", "SUCCESS_HTML_DUAM_CAPTURED_PDF_FAILED"].includes(result.batchStatus)
    ? tracker.pdfFailures + 1
    : 0;
  tracker.timeoutFailures = result.batchStatus === "FAILED_TIMEOUT_CONFIRMED" ? tracker.timeoutFailures + 1 : 0;

  if (/ZERO_BALANCE|NO_CREDIT|INSUFFICIENT_CREDITS/i.test(failureReason)) {
    return "SALDO_2CAPTCHA_INSUFICIENTE";
  }
  if (result.batchStatus === "FAILED_UNKNOWN") {
    return "ERRO_ESTRUTURAL_NOVO";
  }
  if (tracker.captchaFailures >= 5) {
    return "PAUSA_5_FALHAS_CAPTCHA_CONSECUTIVAS";
  }
  if (tracker.municipalFailures >= 5) {
    return "PAUSA_5_FALHAS_MUNICIPAIS_CONSECUTIVAS";
  }
  if (tracker.sessionFailures >= 3) {
    return "PAUSA_3_FALHAS_SESSAO_CONSECUTIVAS";
  }
  if (tracker.pdfFailures >= 3) {
    return "PAUSA_3_FALHAS_PDF_CONSECUTIVAS";
  }
  if (tracker.timeoutFailures >= 3) {
    return "PAUSA_3_TIMEOUTS_CONSECUTIVOS";
  }
  return null;
}

function isSuccessfulOperationalStatus(status) {
  return [
    "SUCCESS_PDF_DUAM_CAPTURED",
    "SUCCESS_WITH_DEBTS_NOT_EMISSIBLE",
    "SUCCESS_NO_DEBTS_CONFIRMED"
  ].includes(String(status || ""));
}

function isReprocessRecommended(batchStatus) {
  return batchStatus === "MUNICIPAL_TEMPORARY_FAILURE"
    || batchStatus === "SUCCESS_HTML_DUAM_CAPTURED_PDF_FAILED"
    || String(batchStatus || "").startsWith("FAILED_");
}

function isFatalBatchStatus(batchStatus) {
  return ["FAILED_SESSION", "FAILED_UNKNOWN"].includes(batchStatus);
}

function computeExecutionDurationMs(consultation) {
  if (!consultation.startedAt) {
    return 0;
  }
  const startedAt = consultation.startedAt.getTime();
  const endedAt = (consultation.completedAt || consultation.failedAt || consultation.updatedAt).getTime();
  return Math.max(0, endedAt - startedAt);
}

function extractOwnerName(consultation, metadata) {
  const candidate = normalizeNullableString(
    metadata.portalTributosContributorName ||
    consultation.rawPayloads.find((payload) => payload.payloadType === "RESPONSE")?.payloadJson?.ownerName ||
    consultation.taxpayer?.name
  );
  if (!candidate || candidate === consultation.municipalRegistration) {
    return null;
  }
  return candidate;
}

function extractSelectedDueDate(consultation, metadata) {
  const direct = normalizeNullableString(metadata.selectedDueDate || metadata.paymentDate);
  if (direct) {
    return direct;
  }
  for (const step of [...consultation.protocolSteps].reverse()) {
    const info = toObject(step.metadata);
    const selectedDueDate = normalizeNullableString(info.selectedDueDate);
    if (selectedDueDate) {
      return selectedDueDate;
    }
  }
  return null;
}

function extractCaptchaRequestId(consultation) {
  for (const event of [...consultation.executionEvents].reverse()) {
    const metadata = toObject(event.metadata);
    const requestId = normalizeNullableString(metadata.requestId || metadata.taskId);
    if (requestId) {
      return requestId;
    }
  }
  return null;
}

function extractCaptchaMetrics(consultation) {
  const attempts = Array.isArray(consultation.captchaSolverAttempts)
    ? consultation.captchaSolverAttempts
    : [];
  const successfulAttempt = [...attempts].reverse().find((attempt) => attempt.success || attempt.tokenReceived) ?? null;
  const provider = normalizeNullableString(successfulAttempt?.solverProvider)
    || normalizeNullableString(
      [...consultation.executionEvents].reverse().find((event) =>
        ["CAPTCHA_TOKEN_RECEIVED", "CAPTCHA_VALIDATION_SUCCESS", "CAPTCHA_VALIDATION_SUCCEEDED"].includes(event.type)
      ) && toObject(
        [...consultation.executionEvents].reverse().find((event) =>
          ["CAPTCHA_TOKEN_RECEIVED", "CAPTCHA_VALIDATION_SUCCESS", "CAPTCHA_VALIDATION_SUCCEEDED"].includes(event.type)
        )?.metadata
      ).solverProvider
    )
    || null;
  const requestId = normalizeNullableString(successfulAttempt?.requestId) || extractCaptchaRequestId(consultation);
  const latencyMs = Number(successfulAttempt?.latencyMs ?? extractCaptchaLatency(consultation));
  const cost = successfulAttempt?.cost != null ? Number(successfulAttempt.cost) : null;

  return {
    provider,
    requestId,
    latencyMs: Number.isFinite(latencyMs) && latencyMs > 0 ? latencyMs : null,
    attempts: attempts.length,
    cost
  };
}

function extractCaptchaLatency(consultation) {
  for (const event of [...consultation.executionEvents].reverse()) {
    const metadata = toObject(event.metadata);
    const latencyMs = Number(metadata.latencyMs ?? metadata.captchaSolverLatencyMs);
    if (Number.isFinite(latencyMs) && latencyMs > 0) {
      return latencyMs;
    }
  }
  return null;
}

function extractPdfError(consultation, metadata) {
  const direct = normalizeNullableString(metadata.duamPdfGenerationError || metadata.pdfError);
  if (direct) {
    return direct;
  }
  for (const step of [...consultation.protocolSteps].reverse()) {
    const stepMetadata = toObject(step.metadata);
    const pdfError = normalizeNullableString(stepMetadata.pdfError);
    if (pdfError) {
      return pdfError;
    }
  }
  for (const interception of [...consultation.pdfInterceptions].reverse()) {
    const interceptionMetadata = toObject(interception.metadata);
    const pdfError = normalizeNullableString(interceptionMetadata.pdfError);
    if (pdfError) {
      return pdfError;
    }
  }
  return null;
}

function extractMunicipalDiagnostics(consultation) {
  const responseTrace = [...consultation.networkTraces]
    .reverse()
    .find((trace) => String(trace.requestUrl || "").includes("DataActionConsultaDebitos"));
  const responsePayload = parseResponsePreview(responseTrace?.responseBodyPreview);
  const data = toObject(responsePayload?.data);
  const dadosDebitos = toObject(data.DadosDebitos);
  const outerMessage = normalizeNullableString(data.Mensagem);
  const innerMessage = normalizeNullableString(dadosDebitos.Mensagem);
  const mergedMessage = outerMessage || innerMessage || extractMunicipalMessageFromError(consultation.errorMessage);
  const debtList = Array.isArray(dadosDebitos.Debitos?.List) ? dadosDebitos.Debitos.List : null;
  const responseStatus = Number.isFinite(responseTrace?.responseStatus) ? responseTrace.responseStatus : null;

  let classification = null;
  if (mergedMessage && /estamos tendo dificuldades em obter a listagem de debitos/i.test(stripAccents(mergedMessage))) {
    classification = "MUNICIPAL_TEMPORARY_FAILURE";
  } else if (hasPortalFrontendLoadFailure(consultation)) {
    classification = "MUNICIPAL_TEMPORARY_FAILURE";
  } else if (
    Array.isArray(debtList) &&
    debtList.length === 0 &&
    (!mergedMessage || /nao foram encontradas guias|nenhum debito|sem debitos/i.test(stripAccents(mergedMessage)))
  ) {
    classification = "SUCCESS_NO_DEBTS_CONFIRMED";
  } else if (consultation.errorMessage && /payload|json|parse|schema/i.test(stripAccents(consultation.errorMessage))) {
    classification = "FAILED_PAYLOAD";
  }

  return {
    classification,
    message: mergedMessage,
    source: responseTrace?.requestUrl || null,
    responseStatus,
    responseUrl: responseTrace?.requestUrl || null,
    shouldPersist: classification === "MUNICIPAL_TEMPORARY_FAILURE"
  };
}

function hasPortalFrontendLoadFailure(consultation) {
  const isFrontendFailureText = (value) => {
    const normalized = stripAccents(value);
    return normalized.includes("_error.html")
      || normalized.includes("load timeout for modules")
      || normalized.includes("requirejs.org/docs/errors.html#timeout")
      || normalized.includes("error adding script")
      || normalized.includes("no retries left")
      || normalized.includes("err_connection_refused");
  };

  const errorMessage = stripAccents(consultation.errorMessage);
  if (isFrontendFailureText(errorMessage)) {
    return true;
  }

  for (const trace of consultation.networkTraces) {
    if (
      isFrontendFailureText(trace.requestUrl)
      || isFrontendFailureText(trace.responseUrl)
      || isFrontendFailureText(trace.responseBodyPreview)
    ) {
      return true;
    }
  }

  for (const step of consultation.protocolSteps) {
    if (
      isFrontendFailureText(step.stepKey)
      || isFrontendFailureText(step.stepKind)
      || isFrontendFailureText(JSON.stringify(toObject(step.metadata)))
    ) {
      return true;
    }
  }

  return false;
}

function extractMunicipalMessageFromError(errorMessage) {
  const normalized = normalizeNullableString(errorMessage);
  if (!normalized) {
    return null;
  }
  const markerIndex = normalized.indexOf(":");
  if (markerIndex === -1) {
    return normalized;
  }
  return normalizeNullableString(normalized.slice(markerIndex + 1));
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

function stripAccents(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function normalizeHostRuntimeEnv() {
  process.env.DATABASE_URL = process.env.FASE19_DATABASE_URL?.trim() || rewriteDockerHostToLocal(
    process.env.DATABASE_URL,
    HOST_DATABASE_URL,
    "@postgres:",
    "@localhost:"
  );
  process.env.REDIS_URL = process.env.FASE19_REDIS_URL?.trim() || rewriteDockerHostToLocal(
    process.env.REDIS_URL,
    HOST_REDIS_URL,
    "redis://redis:",
    "redis://localhost:"
  );
  if (!process.env.DATABASE_URL?.trim()) {
    throw new Error("DATABASE_URL ou FASE19_DATABASE_URL e obrigatoria para o lote Goiania");
  }
  if (!process.env.REDIS_URL?.trim()) {
    throw new Error("REDIS_URL ou FASE19_REDIS_URL e obrigatoria para o lote Goiania");
  }
  process.env.GOIANIA_FLOW_MODE = "portaltributos";
  process.env.GOIANIA_CAPTCHA_MODE = process.env.GOIANIA_CAPTCHA_MODE || "automatic";
  process.env.GOIANIA_ALLOW_REAL_EMISSION = "true";
  process.env.GOIANIA_ALLOW_REAL_PDF_CAPTURE = "true";
  process.env.GOIANIA_DUE_DATE_MODE = "real_execution";
  process.env.GOIANIA_ALLOW_LOCAL_DUE_DATE_FALLBACK = "false";
  process.env.CAPTCHA_PROVIDER_PRIMARY = process.env.CAPTCHA_PROVIDER_PRIMARY || "2captcha";
  process.env.CAPTCHA_PROVIDER_FALLBACK = process.env.CAPTCHA_PROVIDER_FALLBACK || "nopecha_extension";
  process.env.CAPTCHA_PROVIDER_FAILOVER_ENABLED = process.env.CAPTCHA_PROVIDER_FAILOVER_ENABLED || "true";
  process.env.GOIANIA_PROVIDER_WINDOW_WAIT_TIMEOUT_MS = process.env.GOIANIA_PROVIDER_WINDOW_WAIT_TIMEOUT_MS || "600000";
  process.env.GOIANIA_PROVIDER_COOLDOWN_MS = process.env.GOIANIA_PROVIDER_COOLDOWN_MS || "5000";
  process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
    || "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
  process.env.SAFE_RECON_MODE = "false";
  process.env.SAFE_PDF_MODE = "false";
  process.env.SAFE_EMISSION_GUARD = process.env.SAFE_EMISSION_GUARD || "true";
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

function parseBoolean(value, fallback) {
  if (value == null || value === "") {
    return fallback;
  }
  return ["1", "true", "yes", "sim"].includes(String(value).trim().toLowerCase());
}

function toObject(value) {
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

function csvEscape(value) {
  const text = String(value ?? "");
  if (!/[",\n]/.test(text)) {
    return text;
  }
  return `"${text.replace(/"/g, "\"\"")}"`;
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
    if (
      lower.includes("cookie") ||
      lower.includes("authorization") ||
      lower.includes("token") ||
      lower.includes("secret") ||
      lower.includes("apikey") ||
      lower.includes("api_key") ||
      lower.includes("set-cookie")
    ) {
      cloned[key] = "***";
      continue;
    }
    cloned[key] = maskSensitive(current);
  }
  return cloned;
}

async function sha256File(filePath) {
  const buffer = await fs.readFile(filePath);
  return createHash("sha256").update(buffer).digest("hex");
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

main().catch((error) => {
  const message = error instanceof Error ? error.stack || error.message : String(error);
  console.error(`[goiania-batch-tax-capture] ${message}`);
  process.exitCode = 1;
});
