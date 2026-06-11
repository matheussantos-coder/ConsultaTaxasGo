#!/usr/bin/env node

const fs = require("node:fs/promises");
const fsSync = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawnSync } = require("node:child_process");

loadEnvFile(path.join(process.cwd(), ".env"));

const API_BASE_URL = normalizeApiBaseUrl(process.env.NEXT_PUBLIC_API_URL ?? "http://127.0.0.1:3001");
const EXPECTED_RECIPIENT = "matheus.santos@imobi.tech";
const DEFAULT_DOCUMENTS = [
  "64019271000171",
  "48470988000189",
  "39783245000178",
  "39797943000122",
  "66476579000171",
  "45804866000193",
  "54067594000187",
  "24344447000146",
  "27387668000190",
  "60055677000159",
  "60071440000161",
  "35385030000148",
  "43327053000124",
  "42561194000144",
  "36886777000142",
  "31062824000110",
  "57881490000108"
];
const RECENT_CONSULTATION_HOURS = 24;
const GUIDE_GENERATION_TIMEOUT_MS = Number(process.env.APARECIDA_GUIDE_TIMEOUT_MS || "120000");
const CONSULTATION_TIMEOUT_MS = Number(process.env.APARECIDA_CONSULTATION_TIMEOUT_MS || "180000");

async function main() {
  validateEnv();

  const now = new Date();
  const artifactDir = path.join(
    process.cwd(),
    "storage",
    "smokes",
    "email",
    "aparecida-test-batch",
    now.toISOString().slice(0, 10),
    now.toISOString().slice(11, 19).replaceAll(":", "")
  );
  await fs.mkdir(artifactDir, { recursive: true });

  const limit = Number(process.env.APARECIDA_EMAIL_TEST_LIMIT || "5");
  if (!Number.isFinite(limit) || limit <= 0) {
    throw new Error("APARECIDA_EMAIL_TEST_LIMIT_INVALID");
  }

  const requestedDocuments = (
    process.env.APARECIDA_EMAIL_TEST_DOCUMENTS?.split(",").map((value) => onlyDigits(value)).filter(Boolean)
    ?? DEFAULT_DOCUMENTS
  ).slice(0, limit);

  let token = await login();
  const provider = fetchProviderByCode("aparecida");
  if (!provider) {
    throw new Error("APARECIDA_PROVIDER_NOT_FOUND");
  }

  const clientSnapshots = [];
  const consultationSnapshots = [];
  const debtsSummary = [];
  const guideArtifacts = [];
  const dispatches = [];
  const emailEvents = [];
  const failures = [];

  await persistArtifacts({
    artifactDir,
    generatedAt: now,
    limit,
    clientSnapshots,
    consultationSnapshots,
    debtsSummary,
    guideArtifacts,
    dispatches,
    emailEvents,
    failures
  });

  for (const document of requestedDocuments) {
    const formattedDocument = formatCnpj(document);
    const clientSummary = {
      document,
      documentMasked: maskDocument(document),
      providerCode: "aparecida",
      clientId: null,
      consultationId: null,
      status: "STARTED",
      stage: "SELECT_CONSULTATION"
    };

    try {
      let stage = "SELECT_CONSULTATION";
      let consultation = findRecentConsultation(document, RECENT_CONSULTATION_HOURS);
      let consultationOrigin = "reused";

      if (!consultation) {
        stage = "CREATE_CONSULTATION";
        consultationOrigin = "created";
        consultation = await createConsultation(token, formattedDocument);
        stage = "WAIT_CONSULTATION";
        consultation = await waitForConsultation(token, consultation.id, CONSULTATION_TIMEOUT_MS, 3000);
      } else {
        stage = "GET_CONSULTATION";
        consultation = await getConsultation(token, consultation.id);
      }

      clientSummary.stage = stage;
      clientSummary.consultationId = consultation.id;
      consultationSnapshots.push({
        documentMasked: clientSummary.documentMasked,
        consultationId: consultation.id,
        origin: consultationOrigin,
        status: consultation.status,
        providerCode: consultation.providerCode,
        debtsCount: Array.isArray(consultation.debts) ? consultation.debts.length : 0
      });

      if (consultation.status !== "SUCCESS" && consultation.status !== "PARTIAL_SUCCESS") {
        clientSummary.status = "SKIPPED_CONSULTATION_NOT_SUCCESS";
        failures.push({
          documentMasked: clientSummary.documentMasked,
          consultationId: consultation.id,
          reason: clientSummary.status,
          consultationStatus: consultation.status
        });
        clientSnapshots.push(clientSummary);
        continue;
      }

      if (!Array.isArray(consultation.debts) || !consultation.debts.length) {
        clientSummary.status = "SKIPPED_NO_DEBTS";
        debtsSummary.push({
          documentMasked: clientSummary.documentMasked,
          consultationId: consultation.id,
          debtsCount: 0,
          totalAmount: 0
        });
        clientSnapshots.push(clientSummary);
        continue;
      }

      stage = "ENSURE_CLIENT_BUNDLE";
      clientSummary.stage = stage;
      const client = await ensureClientBundle(token, {
        providerId: consultation.providerId,
        document,
        formattedDocument,
        consultation
      });

      clientSummary.clientId = client.client.id;
      clientSummary.contactId = client.contact.id;
      clientSummary.providerAccountId = client.providerAccount.id;

      stage = "RESOLVE_GUIDES";
      clientSummary.stage = stage;
      const guideResults = await resolveGuideArtifactsForConsultation({
        consultation,
        document,
        formattedDocument,
        guideService: null
      });
      guideArtifacts.push(...guideResults.summaryRows.map((row) => ({
        documentMasked: clientSummary.documentMasked,
        consultationId: consultation.id,
        ...row
      })));

      for (const artifact of guideResults.persistableArtifacts) {
        stage = "PERSIST_GUIDE_EVIDENCE";
        clientSummary.stage = stage;
        await ensureConsultationEvidence({
          consultationId: consultation.id,
          providerCode: "aparecida",
          evidenceType: artifact.evidenceType,
          filePath: artifact.filePath,
          mimeType: artifact.mimeType,
          metadata: artifact.metadata
        });
      }

      const totalAmount = consultation.debts.reduce((sum, debt) => sum + Number(debt.totalAmount || 0), 0);
      debtsSummary.push({
        documentMasked: clientSummary.documentMasked,
        consultationId: consultation.id,
        debtsCount: consultation.debts.length,
        totalAmount,
        debtRows: consultation.debts.map((debt) => ({
          debtType: debt.debtType,
          debtReference: debt.debtReference,
          totalAmount: debt.totalAmount,
          dueDate: debt.dueDate,
          municipalKey:
            debt.metadata?.municipalKey
            ?? debt.metadata?.identifiers?.duam
            ?? debt.metadata?.raw?.duam
            ?? null
        }))
      });

      const existingDispatch = findExistingBatchDispatch({
        clientId: client.client.id,
        consultationId: consultation.id,
        templateKey: "municipal_debts_test_batch"
      });

      let dispatchDetail;
      let effectiveRecipients = [];
      let reusedExistingDispatch = false;

      if (existingDispatch) {
        stage = "GET_EXISTING_DISPATCH";
        clientSummary.stage = stage;
        reusedExistingDispatch = true;
        dispatchDetail = await getDispatch(token, existingDispatch.id);
        effectiveRecipients = extractEffectiveRecipientsFromDispatch(dispatchDetail);
      } else {
        stage = "CREATE_DISPATCH";
        clientSummary.stage = stage;
        const createdDispatch = await createDispatch(token, {
          clientId: client.client.id,
          consultationId: consultation.id,
          templateKey: "municipal_debts_test_batch",
          includeAttachments: true
        });
        stage = "SEND_DISPATCH";
        clientSummary.stage = stage;
        const sentDispatch = await sendDispatch(token, createdDispatch.dispatch.id);
        stage = "GET_DISPATCH_DETAIL";
        clientSummary.stage = stage;
        dispatchDetail = await getDispatch(token, createdDispatch.dispatch.id);
        effectiveRecipients = Array.isArray(sentDispatch.effectiveRecipients) ? sentDispatch.effectiveRecipients : [];
      }

      dispatches.push({
        documentMasked: clientSummary.documentMasked,
        consultationId: consultation.id,
        dispatchId: dispatchDetail.dispatch.id,
        status: dispatchDetail.dispatch.status,
        providerHttpStatus: dispatchDetail.dispatch.providerHttpStatus,
        providerMessageId: dispatchDetail.dispatch.providerMessageId,
        effectiveRecipients,
        reusedExistingDispatch,
        attachments: dispatchDetail.attachments.map((attachment) => ({
          id: attachment.id,
          fileName: attachment.fileName,
          attachStatus: attachment.attachStatus,
          attachIntent: attachment.attachIntent
        }))
      });
      emailEvents.push({
        documentMasked: clientSummary.documentMasked,
        dispatchId: dispatchDetail.dispatch.id,
        eventTypes: dispatchDetail.events.map((event) => event.eventType),
        events: dispatchDetail.events
      });

      clientSummary.status = "SENT";
      clientSnapshots.push(clientSummary);
    } catch (error) {
      clientSummary.status = "FAILED";
      clientSnapshots.push(clientSummary);
      failures.push({
        documentMasked: clientSummary.documentMasked,
        consultationId: clientSummary.consultationId,
        stage: clientSummary.stage,
        reason: error instanceof Error ? error.message : String(error)
      });
    }

    await persistArtifacts({
      artifactDir,
      generatedAt: now,
      limit,
      clientSnapshots,
      consultationSnapshots,
      debtsSummary,
      guideArtifacts,
      dispatches,
      emailEvents,
      failures
    });
  }

  const summary = {
    executedAt: now.toISOString(),
    limit,
    selectedDocuments: requestedDocuments.map((document) => maskDocument(document)),
    clientsProcessed: clientSnapshots.length,
    consultationsExecuted: consultationSnapshots.length,
    consultationsWithDebts: debtsSummary.filter((item) => item.debtsCount > 0).length,
    totalDebts: debtsSummary.reduce((sum, item) => sum + Number(item.debtsCount || 0), 0),
    totalAmount: debtsSummary.reduce((sum, item) => sum + Number(item.totalAmount || 0), 0),
    pdfsReady: guideArtifacts.filter((item) => item.guideStatus === "PDF_READY").length,
    htmlsReady: guideArtifacts.filter((item) => item.guideStatus === "HTML_READY").length,
    guideUnavailable: guideArtifacts.filter((item) => item.guideStatus === "GUIDE_NOT_AVAILABLE").length,
    dispatchesCreated: dispatches.length,
    emailsAccepted: dispatches.filter((item) => item.status === "ACCEPTED").length,
    effectiveRecipients: [...new Set(dispatches.flatMap((item) => item.effectiveRecipients))],
    providerMessageIds: dispatches.map((item) => item.providerMessageId).filter(Boolean),
    failures
  };

  await persistArtifacts({
    artifactDir,
    generatedAt: now,
    limit,
    clientSnapshots,
    consultationSnapshots,
    debtsSummary,
    guideArtifacts,
    dispatches,
    emailEvents,
    failures,
    summary
  });

  process.stdout.write(`${JSON.stringify(maskDeep(summary), null, 2)}\n`);
}

async function persistArtifacts(input) {
  const summary = input.summary ?? buildSummary(input);
  await writeJson(path.join(input.artifactDir, "metadata.json"), {
    generatedAt: input.generatedAt.toISOString(),
    apiBaseUrl: API_BASE_URL,
    env: {
      EMAIL_DELIVERY_MODE: process.env.EMAIL_DELIVERY_MODE,
      EMAIL_REAL_SEND_ENABLED: process.env.EMAIL_REAL_SEND_ENABLED,
      EMAIL_TEST_MODE: process.env.EMAIL_TEST_MODE,
      EMAIL_TEST_RECIPIENT: process.env.EMAIL_TEST_RECIPIENT,
      EMAIL_FROM_ADDRESS: process.env.EMAIL_FROM_ADDRESS,
      LOCAWEB_SMTP_ATTACHMENT_SUPPORT: process.env.LOCAWEB_SMTP_ATTACHMENT_SUPPORT,
      APARECIDA_EMAIL_TEST_LIMIT: String(input.limit),
      APARECIDA_GUIDE_TIMEOUT_MS: String(GUIDE_GENERATION_TIMEOUT_MS),
      APARECIDA_CONSULTATION_TIMEOUT_MS: String(CONSULTATION_TIMEOUT_MS),
      LOCAWEB_SMTP_TOKEN: "<present>"
    }
  });
  await writeJson(path.join(input.artifactDir, "clients-selected.json"), input.clientSnapshots);
  await writeJson(path.join(input.artifactDir, "consultations.json"), input.consultationSnapshots);
  await writeJson(path.join(input.artifactDir, "debts-summary.json"), input.debtsSummary);
  await writeJson(path.join(input.artifactDir, "guide-artifacts.json"), input.guideArtifacts);
  await writeJson(path.join(input.artifactDir, "dispatches.json"), input.dispatches);
  await writeJson(path.join(input.artifactDir, "email-events.json"), input.emailEvents);
  await writeJson(path.join(input.artifactDir, "smoke-summary.json"), summary);
}

function buildSummary(input) {
  return {
    executedAt: input.generatedAt.toISOString(),
    limit: input.limit,
    selectedDocuments: input.clientSnapshots.map((item) => item.documentMasked),
    clientsProcessed: input.clientSnapshots.length,
    consultationsExecuted: input.consultationSnapshots.length,
    consultationsWithDebts: input.debtsSummary.filter((item) => item.debtsCount > 0).length,
    totalDebts: input.debtsSummary.reduce((sum, item) => sum + Number(item.debtsCount || 0), 0),
    totalAmount: input.debtsSummary.reduce((sum, item) => sum + Number(item.totalAmount || 0), 0),
    pdfsReady: input.guideArtifacts.filter((item) => item.guideStatus === "PDF_READY").length,
    htmlsReady: input.guideArtifacts.filter((item) => item.guideStatus === "HTML_READY").length,
    guideUnavailable: input.guideArtifacts.filter((item) => item.guideStatus === "GUIDE_NOT_AVAILABLE").length,
    dispatchesCreated: input.dispatches.length,
    emailsAccepted: input.dispatches.filter((item) => item.status === "ACCEPTED").length,
    effectiveRecipients: [...new Set(input.dispatches.flatMap((item) => item.effectiveRecipients))],
    providerMessageIds: input.dispatches.map((item) => item.providerMessageId).filter(Boolean),
    failures: input.failures
  };
}

function validateEnv() {
  const required = {
    EMAIL_DELIVERY_MODE: "real",
    EMAIL_REAL_SEND_ENABLED: "true",
    EMAIL_TEST_MODE: "true",
    EMAIL_TEST_RECIPIENT: EXPECTED_RECIPIENT,
    EMAIL_FROM_ADDRESS: "no-reply@envio.imobitechbrasil.com.br",
    LOCAWEB_SMTP_ATTACHMENT_SUPPORT: "false"
  };

  for (const [key, expected] of Object.entries(required)) {
    if ((process.env[key] ?? "").trim() !== expected) {
      throw new Error(`ENV_INVALID_${key}`);
    }
  }

  if (!process.env.LOCAWEB_SMTP_TOKEN?.trim()) {
    throw new Error("ENV_INVALID_LOCAWEB_SMTP_TOKEN");
  }
}

async function login() {
  const response = await fetch(`${API_BASE_URL}/api/v1/auth/token`, {
    method: "POST",
    headers: {
      "content-type": "application/json"
    },
    body: JSON.stringify({
      sub: "aparecida-email-test-batch",
      email: EXPECTED_RECIPIENT,
      tenantId: "11111111-1111-1111-1111-111111111111",
      workspaceId: "22222222-2222-2222-2222-222222222222",
      roles: ["ADMIN", "SYSTEM"]
    })
  });

  if (!response.ok) {
    throw new Error(`AUTH_FAILED_${response.status}`);
  }

  const payload = await response.json();
  return payload.accessToken;
}

async function fetchJson(url, token, init = {}) {
  let lastError = null;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await fetch(url, {
        ...init,
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          ...(init.headers ?? {})
        }
      });

      const text = await response.text();
      const payload = text ? JSON.parse(text) : null;

      if (!response.ok) {
        throw new Error(payload?.message ?? `HTTP_${response.status}`);
      }

      return payload;
    } catch (error) {
      lastError = error;
      if (!(error instanceof TypeError) || attempt === 3) {
        break;
      }
      await sleep(1000 * attempt);
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

async function createConsultation(token, municipalRegistration) {
  return fetchJson(`${API_BASE_URL}/api/v1/consultations`, token, {
    method: "POST",
    headers: {
      "x-correlation-id": `aparecida-email-batch-${Date.now()}-${Math.random().toString(16).slice(2)}`
    },
    body: JSON.stringify({
      providerCode: "aparecida",
      municipalRegistration,
      metadata: {
        source: "aparecida-email-test-batch",
        guideGeneration: false
      }
    })
  });
}

async function getConsultation(token, consultationId) {
  return fetchJson(`${API_BASE_URL}/api/v1/consultations/${consultationId}`, token);
}

async function waitForConsultation(token, consultationId, timeoutMs, pollIntervalMs) {
  const startedAt = Date.now();
  while (Date.now() - startedAt <= timeoutMs) {
    const consultation = await getConsultation(token, consultationId);
    if (["SUCCESS", "PARTIAL_SUCCESS", "FAILED", "BLOCKED", "TIMEOUT"].includes(consultation.status)) {
      return consultation;
    }

    await sleep(pollIntervalMs);
  }

  throw new Error(`CONSULTATION_TIMEOUT_${consultationId}`);
}

async function ensureClientBundle(token, input) {
  const clients = await fetchJson(`${API_BASE_URL}/api/v1/clients`, token);
  const existingClient = clients.find((client) => onlyDigits(client.document) === input.document);
  const taxpayerName = String(input.consultation.metadata?.selectedTaxpayer?.nome ?? `Cliente Aparecida ${input.document.slice(-4)}`);
  const documentType = input.document.length === 14 ? "CNPJ" : "CPF";

  const client = existingClient
    ? await fetchJson(`${API_BASE_URL}/api/v1/clients/${existingClient.id}`, token)
    : await fetchJson(`${API_BASE_URL}/api/v1/clients`, token, {
        method: "POST",
        body: JSON.stringify({
          name: taxpayerName,
          document: input.formattedDocument,
          documentType
        })
      }).then((created) => fetchJson(`${API_BASE_URL}/api/v1/clients/${created.id}`, token));

  const safeContactEmail = `aparecida.teste+${input.document.slice(-6)}@imobi.tech`;
  const activeContacts = Array.isArray(client.contacts) ? client.contacts.filter((contact) => contact.isActive) : [];
  let contact = activeContacts[0] ?? null;

  if (!contact) {
    contact = await fetchJson(`${API_BASE_URL}/api/v1/clients/${client.id}/contacts`, token, {
      method: "POST",
      body: JSON.stringify({
        email: safeContactEmail,
        name: "Contato teste Aparecida",
        role: "FINANCE",
        isPrimary: true,
        isBilling: true,
        isActive: true
      })
    });
  }

  const providerAccounts = Array.isArray(client.providerAccounts) ? client.providerAccounts : [];
  let providerAccount = providerAccounts.find(
    (account) => account.providerId === input.providerId && onlyDigits(account.municipalRegistration) === input.document
  );

  if (!providerAccount) {
    providerAccount = await fetchJson(`${API_BASE_URL}/api/v1/clients/${client.id}/provider-accounts`, token, {
      method: "POST",
      body: JSON.stringify({
        providerId: input.providerId,
        municipalRegistration: input.formattedDocument
      })
    });
  }

  return {
    client,
    contact,
    providerAccount
  };
}

async function resolveGuideArtifactsForConsultation(input) {
  const capabilities = input.consultation.metadata?.capabilities ?? {};
  const supportsGuideGeneration = capabilities.supportsGuideGeneration === true;
  const summaryRows = [];
  const persistableArtifacts = [];
  const artifactCache = new Map();

  for (const debt of input.consultation.debts) {
    const debtMetadata = debt.metadata ?? {};
    const duam = Number(
      debtMetadata.identifiers?.duam
      ?? debtMetadata.raw?.duam
      ?? debtMetadata.municipalKey
    );
    const parcela = Number(
      debtMetadata.installment
      ?? debtMetadata.raw?.parcela
      ?? 0
    );

    const artifactKey = Number.isFinite(duam) ? String(duam) : `${debt.debtReference}:${parcela}`;
    let artifact = artifactCache.get(artifactKey) ?? findExistingGuideArtifact(input.document, duam);
    let generationAttempted = false;

    if (!artifact && supportsGuideGeneration && Number.isFinite(duam)) {
      generationAttempted = true;
      artifact = await generateGuideArtifact(input.guideService, input.formattedDocument, duam, parcela).catch((error) => ({
        status: "GUIDE_NOT_AVAILABLE",
        error: error instanceof Error ? error.message : String(error),
        filePath: null,
        htmlPath: null,
        pdfPath: null,
        files: []
      }));
    }

    artifactCache.set(artifactKey, artifact);

    const guideStatus = artifact?.status ?? "GUIDE_NOT_AVAILABLE";
    const commonMetadata = {
      source: "aparecida-email-test-batch",
      guideStatus,
      generationAttempted,
      duam: Number.isFinite(duam) ? duam : null,
      parcela,
      debtReference: debt.debtReference,
      debtType: debt.debtType
    };

    if (artifact?.pdfPath) {
      persistableArtifacts.push({
        evidenceType: "PDF_CAPTURED",
        filePath: artifact.pdfPath,
        mimeType: "application/pdf",
        metadata: {
          ...commonMetadata,
          artifactFormat: "PDF"
        }
      });
    }

    if (artifact?.htmlPath) {
      persistableArtifacts.push({
        evidenceType: "HTML_DUAM_CAPTURED",
        filePath: artifact.htmlPath,
        mimeType: "text/html",
        metadata: {
          ...commonMetadata,
          artifactFormat: "HTML"
        }
      });
    }

    summaryRows.push({
      debtReference: debt.debtReference,
      debtType: debt.debtType,
      duam: Number.isFinite(duam) ? duam : null,
      parcela,
      guideStatus,
      generationAttempted,
      pdfPath: artifact?.pdfPath ?? null,
      htmlPath: artifact?.htmlPath ?? null,
      error: artifact?.error ?? null
    });
  }

  return {
    summaryRows,
    persistableArtifacts
  };
}

async function generateGuideArtifact(service, document, duam, parcela) {
  try {
    return generateGuideArtifactInWorker(document, duam, parcela);
  } catch (workerError) {
    if (!service) {
      throw workerError;
    }

    const result = await service.generateGuide({
      document,
      duam,
      parcela,
      headless: true
    });

    const pdfPath = result.pdfPath && fsSync.existsSync(result.pdfPath) ? result.pdfPath : null;
    const htmlPath = result.htmlPath && fsSync.existsSync(result.htmlPath) ? result.htmlPath : null;

    if (pdfPath) {
      const header = fsSync.readFileSync(pdfPath).subarray(0, 4).toString("utf8");
      if (header !== "%PDF") {
        throw new Error(`INVALID_PDF_HEADER_${duam}`);
      }
    }

    return {
      status: pdfPath ? "PDF_READY" : (htmlPath ? "HTML_READY" : "GUIDE_NOT_AVAILABLE"),
      pdfPath,
      htmlPath,
      filePath: pdfPath ?? htmlPath,
      error: null
    };
  }
}

function generateGuideArtifactInWorker(document, duam, parcela) {
  const inlineScript = `
    const fs = require("node:fs");
    const path = require("node:path");
    const {
      AparecidaDebtMapper,
      AparecidaDebtService,
      AparecidaGuideMapper,
      AparecidaGuideService,
      AparecidaHttpClient,
      AparecidaSessionService,
      AparecidaSignatureService,
      AparecidaTaxpayerService
    } = require("/app/providers/aparecida/dist/index.js");

    async function main() {
      const document = ${JSON.stringify(document)};
      const duam = ${Number(duam)};
      const parcela = ${Number(parcela)};
      const sessionService = new AparecidaSessionService();
      const signatureService = new AparecidaSignatureService();
      const httpClient = new AparecidaHttpClient(sessionService, signatureService);
      const taxpayerService = new AparecidaTaxpayerService(httpClient);
      const debtService = new AparecidaDebtService(httpClient);
      const debtMapper = new AparecidaDebtMapper();
      const guideMapper = new AparecidaGuideMapper();
      const service = new AparecidaGuideService(
        sessionService,
        taxpayerService,
        debtService,
        debtMapper,
        guideMapper
      );

      const result = await service.generateGuide({
        document,
        duam,
        parcela,
        headless: true
      });

      const pdfPath = result.pdfPath && fs.existsSync(result.pdfPath) ? result.pdfPath : null;
      const htmlPath = result.htmlPath && fs.existsSync(result.htmlPath) ? result.htmlPath : null;
      if (pdfPath) {
        const header = fs.readFileSync(pdfPath).subarray(0, 4).toString("utf8");
        if (header !== "%PDF") {
          throw new Error("INVALID_PDF_HEADER");
        }
      }

      process.stdout.write(JSON.stringify({
        status: pdfPath ? "PDF_READY" : (htmlPath ? "HTML_READY" : "GUIDE_NOT_AVAILABLE"),
        pdfPath,
        htmlPath,
        filePath: pdfPath || htmlPath || null,
        error: null
      }));
    }

    main().catch((error) => {
      process.stderr.write(error instanceof Error ? error.stack || error.message : String(error));
      process.exit(1);
    });
  `;

  const result = spawnSync(
    "docker",
    ["exec", "-i", "fiscal-worker", "node", "-e", inlineScript],
    {
      encoding: "utf8",
      maxBuffer: 10 * 1024 * 1024,
      timeout: GUIDE_GENERATION_TIMEOUT_MS
    }
  );

  if (result.error?.code === "ETIMEDOUT") {
    throw new Error(`GUIDE_GENERATION_TIMEOUT_${duam}`);
  }

  if (result.status !== 0) {
    throw new Error(result.stderr.trim() || result.stdout.trim() || `GUIDE_GENERATION_FAILED_${duam}`);
  }

  const payload = JSON.parse(result.stdout.trim());
  if (payload.pdfPath) {
    const header = fsSync.readFileSync(payload.pdfPath).subarray(0, 4).toString("utf8");
    if (header !== "%PDF") {
      throw new Error(`INVALID_PDF_HEADER_${duam}`);
    }
  }

  return payload;
}

function findExistingGuideArtifact(document, duam) {
  const token = maskDocumentForPath(document);
  const root = path.join(process.cwd(), "storage", "guides", "aparecida");
  if (!fsSync.existsSync(root)) {
    return null;
  }

  const datedFolders = fsSync.readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
    .reverse();

  for (const dateFolder of datedFolders) {
    const guideDir = path.join(root, dateFolder, token, String(duam));
    if (!fsSync.existsSync(guideDir)) {
      continue;
    }

    const pdfPath = path.join(guideDir, "duam.pdf");
    if (fsSync.existsSync(pdfPath)) {
      const header = fsSync.readFileSync(pdfPath).subarray(0, 4).toString("utf8");
      if (header === "%PDF") {
        const htmlPath = fsSync.existsSync(path.join(guideDir, "jasper-response.html"))
          ? path.join(guideDir, "jasper-response.html")
          : null;
        return {
          status: "PDF_READY",
          pdfPath,
          htmlPath,
          filePath: pdfPath,
          error: null
        };
      }
    }

    const htmlPath = path.join(guideDir, "jasper-response.html");
    if (fsSync.existsSync(htmlPath)) {
      return {
        status: "HTML_READY",
        pdfPath: null,
        htmlPath,
        filePath: htmlPath,
        error: null
      };
    }
  }

  return null;
}

async function ensureConsultationEvidence(input) {
  if (!fsSync.existsSync(input.filePath)) {
    return null;
  }

  const existing = runSqlJson(`
    select row_to_json(t)
    from (
      select id, "filePath"
      from "ConsultationEvidence"
      where "consultationId" = '${escapeSql(input.consultationId)}'
        and "filePath" = '${escapeSql(path.resolve(input.filePath))}'
      limit 1
    ) t;
  `);

  if (existing) {
    return existing;
  }

  const checksum = sha256File(input.filePath);
  const metadata = JSON.stringify(input.metadata).replaceAll("'", "''");
  const evidenceId = crypto.randomUUID();
  runSql(`
    insert into "ConsultationEvidence" (
      "id",
      "consultationId",
      "providerCode",
      "evidenceType",
      "filePath",
      "checksum",
      "mimeType",
      "metadata",
      "createdAt"
    ) values (
      '${evidenceId}',
      '${escapeSql(input.consultationId)}',
      '${escapeSql(input.providerCode)}',
      '${escapeSql(input.evidenceType)}',
      '${escapeSql(path.resolve(input.filePath))}',
      '${checksum}',
      '${escapeSql(input.mimeType)}',
      '${metadata}'::jsonb,
      now()
    );
  `);

  return {
    id: evidenceId,
    filePath: path.resolve(input.filePath)
  };
}

async function createDispatch(token, payload) {
  return fetchJson(`${API_BASE_URL}/api/v1/email-dispatches/dry-run`, token, {
    method: "POST",
    body: JSON.stringify(payload)
  });
}

async function sendDispatch(token, dispatchId) {
  return fetchJson(`${API_BASE_URL}/api/v1/email-dispatches/${dispatchId}/send`, token, {
    method: "POST",
    body: JSON.stringify({})
  });
}

async function getDispatch(token, dispatchId) {
  return fetchJson(`${API_BASE_URL}/api/v1/email-dispatches/${dispatchId}`, token);
}

function findRecentConsultation(document, recentHours) {
  return runSqlJson(`
    select row_to_json(t)
    from (
      select
        c.id,
        c.status,
        c."requestedAt"
      from "Consultation" c
      inner join "Provider" p on p.id = c."providerId"
      where p.code = 'aparecida'
        and regexp_replace(c."municipalRegistration", '\\D', '', 'g') = '${escapeSql(document)}'
        and c.status in ('SUCCESS', 'PARTIAL_SUCCESS')
        and c."createdAt" >= now() - interval '${Number(recentHours)} hours'
      order by c."createdAt" desc
      limit 1
    ) t;
  `);
}

function findExistingBatchDispatch(input) {
  return runSqlJson(`
    select row_to_json(t)
    from (
      select
        d.id,
        d.status,
        d."providerMessageId"
      from "EmailDispatch" d
      where d."clientId" = '${escapeSql(input.clientId)}'
        and d."consultationId" = '${escapeSql(input.consultationId)}'
        and d."templateKey" = '${escapeSql(input.templateKey)}'
        and d.channel = 'EMAIL'
        and d.status in ('DRY_RUN', 'SENDING', 'ACCEPTED', 'DELIVERED', 'OPENED')
      order by d."createdAt" desc
      limit 1
    ) t;
  `);
}

function extractEffectiveRecipientsFromDispatch(dispatchDetail) {
  const collected = [];
  for (const event of dispatchDetail.events ?? []) {
    const recipients = event.payload?.effectiveRecipients;
    if (Array.isArray(recipients)) {
      collected.push(...recipients);
    }
  }
  return [...new Set(collected)];
}

function fetchProviderByCode(providerCode) {
  return runSqlJson(`
    select row_to_json(t)
    from (
      select id, code, name
      from "Provider"
      where code = '${escapeSql(providerCode)}'
      limit 1
    ) t;
  `);
}

function runSqlJson(sql) {
  const result = spawnSync(
    "docker",
    ["exec", "-i", "fiscal-postgres", "psql", "-U", "fiscal_user", "-d", "fiscal_gateway", "-t", "-A"],
    {
      input: `${sql.trim()}\n`,
      encoding: "utf8"
    }
  );

  if (result.status !== 0) {
    throw new Error(result.stderr.trim() || "SQL_EXEC_FAILED");
  }

  const output = result.stdout.trim();
  return output ? JSON.parse(output) : null;
}

function runSql(sql) {
  const result = spawnSync(
    "docker",
    ["exec", "-i", "fiscal-postgres", "psql", "-U", "fiscal_user", "-d", "fiscal_gateway", "-t", "-A"],
    {
      input: `${sql.trim()}\n`,
      encoding: "utf8"
    }
  );

  if (result.status !== 0) {
    throw new Error(result.stderr.trim() || "SQL_EXEC_FAILED");
  }

  return result.stdout.trim();
}

function sha256File(filePath) {
  return crypto.createHash("sha256").update(fsSync.readFileSync(filePath)).digest("hex");
}

async function writeJson(filePath, payload) {
  await fs.writeFile(filePath, `${JSON.stringify(maskDeep(payload), null, 2)}\n`, "utf8");
}

function maskDeep(value) {
  if (typeof value === "string") {
    return maskString(value);
  }

  if (Array.isArray(value)) {
    return value.map((entry) => maskDeep(entry));
  }

  if (value && typeof value === "object") {
    const output = {};
    for (const [key, entry] of Object.entries(value)) {
      if (key.toLowerCase().includes("token")) {
        output[key] = "<masked>";
        continue;
      }

      output[key] = maskDeep(entry);
    }
    return output;
  }

  return value;
}

function maskString(value) {
  return maskEmail(value).replace(/\b\d{14}\b/gu, (document) => maskDocument(document));
}

function maskEmail(value) {
  return value.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/giu, (email) => {
    const [localPart, domain] = email.split("@");
    if (!domain) {
      return "***";
    }

    const visible = localPart.slice(0, 2);
    return `${visible}${"*".repeat(Math.max(localPart.length - 2, 1))}@${domain}`;
  });
}

function maskDocument(value) {
  const digits = onlyDigits(value);
  if (digits.length === 14) {
    return `${digits.slice(0, 2)}.***.***/****-${digits.slice(-2)}`;
  }
  if (digits.length === 11) {
    return `${digits.slice(0, 3)}.***.***-${digits.slice(-2)}`;
  }
  return "***";
}

function onlyDigits(value) {
  return String(value || "").replace(/\D/gu, "");
}

function formatCnpj(value) {
  const digits = onlyDigits(value);
  if (digits.length !== 14) {
    return value;
  }

  return `${digits.slice(0, 2)}.${digits.slice(2, 5)}.${digits.slice(5, 8)}/${digits.slice(8, 12)}-${digits.slice(12)}`;
}

function maskDocumentForPath(value) {
  const digits = onlyDigits(value);
  if (digits.length !== 14) {
    return digits || "documento";
  }

  return `${digits.slice(0, 2)}.xxx.xxx_xxxx-${digits.slice(-2)}`;
}

function escapeSql(value) {
  return String(value).replaceAll("'", "''");
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function loadEnvFile(filePath) {
  if (!fsSync.existsSync(filePath)) {
    return;
  }

  const content = fsSync.readFileSync(filePath, "utf8");
  for (const line of content.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }

    const separatorIndex = trimmed.indexOf("=");
    if (separatorIndex === -1) {
      continue;
    }

    const key = trimmed.slice(0, separatorIndex).trim();
    if (!key || process.env[key] !== undefined) {
      continue;
    }

    process.env[key] = trimmed.slice(separatorIndex + 1).trim();
  }
}

function normalizeApiBaseUrl(value) {
  return String(value).replace("://localhost", "://127.0.0.1");
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.stack || error.message : String(error)}\n`);
  process.exit(1);
});
