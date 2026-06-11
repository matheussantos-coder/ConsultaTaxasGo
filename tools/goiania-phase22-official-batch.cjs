const fs = require("node:fs/promises");
const fsSync = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const API_BASE_URL = process.env.GOIANIA_API_BASE_URL || "http://localhost:3001";
const STORAGE_ROOT = path.resolve(process.cwd(), "storage", "taxas-goiania");
const PHASE_REPORT_PATH = path.resolve(
  process.cwd(),
  "RELATORIO_FASE_22_REPROCESSAMENTO_5776686_E_PERSISTENCIA_BANCO.md"
);
const PERSISTENCE_REPORT_PATH = path.resolve(
  process.cwd(),
  "PERSISTENCIA_OFICIAL_CONSULTAS_GOIANIA.md"
);
const REPROCESS_REPORT_PATH = path.resolve(
  process.cwd(),
  "REPROCESSAMENTO_5776686_DIAGNOSTICO.md"
);
const OPERATIONAL_TENANT_ID = "11111111-1111-1111-1111-111111111111";
const OPERATIONAL_WORKSPACE_ID = "22222222-2222-2222-2222-222222222222";
const TERMINAL_STATUSES = new Set(["SUCCESS", "PARTIAL_SUCCESS", "FAILED", "TIMEOUT", "BLOCKED"]);
const FOCUSED_REGISTRATIONS = ["5776686"];
const REGRESSION_REGISTRATIONS = ["5211476", "5903531"];

async function main() {
  loadDotEnv(path.resolve(process.cwd(), ".env"));

  const args = parseArgs(process.argv.slice(2));
  normalizeEnv();

  const mode = args.mode || "all";
  const batchDate = getBrazilDateStamp();
  const batchRoot = path.join(STORAGE_ROOT, batchDate, "fase-22");
  await fs.mkdir(batchRoot, { recursive: true });

  const token = await login();
  const groups = [];

  if (args.registrations.length) {
    for (const registration of args.registrations) {
      groups.push({
        name: `manual-${registration}`,
        registrations: [registration]
      });
    }
  } else {
    if (mode === "focused" || mode === "all") {
      groups.push({
        name: "reprocessamento-5776686",
        registrations: FOCUSED_REGISTRATIONS
      });
    }

    if (mode === "regression" || mode === "all") {
      for (const registration of REGRESSION_REGISTRATIONS) {
        groups.push({
          name: `regressao-${registration}`,
          registrations: [registration]
        });
      }
    }
  }

  const groupResults = [];

  for (const group of groups) {
    const createdBatch = await createBatch(token, {
      registrations: group.registrations,
      label: group.name,
      delayMs: Math.max(0, Number(process.env.GOIANIA_BATCH_DELAY_MS || 5000)),
      metadata: {
        phase: "fase-22",
        requestedMode: mode
      }
    });

    const batch = await waitForBatch(
      token,
      createdBatch.batchId,
      group.registrations.length,
      Math.max(300000, Number(process.env.GOIANIA_PHASE22_TIMEOUT_MS || 900000)),
      5000
    );

    const exported = [];
    for (const item of batch.consultations) {
      const details = await getConsultation(token, item.consultationId);
      const payloads = await getConsultationPayloads(token, item.consultationId);
      const protocol = await getConsultationProtocol(token, item.consultationId);
      const captcha = await getConsultationCaptcha(token, item.consultationId);
      const pdf = await getConsultationPdf(token, item.consultationId);
      const exportResult = await exportConsultationArtifacts({
        batchRoot,
        groupName: group.name,
        consultation: details,
        payloads,
        protocol,
        captcha,
        pdf,
        token
      });
      exported.push(exportResult);
    }

    groupResults.push({
      batchId: createdBatch.batchId,
      groupName: group.name,
      registrations: group.registrations,
      exported
    });
  }

  const focusedResult =
    groupResults
      .flatMap((group) => group.exported)
      .find((item) => item.municipalRegistration === "5776686") || null;
  const regressionResults = groupResults
    .flatMap((group) => group.exported)
    .filter((item) => REGRESSION_REGISTRATIONS.includes(item.municipalRegistration));

  const summary = {
    generatedAt: new Date().toISOString(),
    batchRoot,
    mode,
    groups: groupResults.map((group) => ({
      batchId: group.batchId,
      groupName: group.groupName,
        registrations: group.registrations,
        results: group.exported.map(toSummaryRow)
      })),
    focusedResult,
    regressionResults
  };

  await fs.writeFile(path.join(batchRoot, "fase22-summary.json"), JSON.stringify(summary, null, 2), "utf8");
  await fs.writeFile(PHASE_REPORT_PATH, renderPhaseReport(summary), "utf8");
  await fs.writeFile(PERSISTENCE_REPORT_PATH, renderPersistenceReport(summary), "utf8");
  await fs.writeFile(REPROCESS_REPORT_PATH, renderReprocessReport(summary), "utf8");

  console.log(JSON.stringify(summary, null, 2));
}

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === "--mode") {
      args.mode = argv[index + 1];
      index += 1;
      continue;
    }
    if (token === "--registrations") {
      args.registrations = String(argv[index + 1] || "")
        .split(",")
        .map((value) => value.replace(/\D/g, ""))
        .filter(Boolean);
      index += 1;
    }
  }
  args.registrations = args.registrations || [];
  return args;
}

function normalizeEnv() {
  process.env.GOIANIA_FLOW_MODE = "portaltributos";
  process.env.GOIANIA_CAPTCHA_MODE = "automatic";
  process.env.CAPTCHA_PROVIDER_PRIMARY = process.env.CAPTCHA_PROVIDER_PRIMARY || "2captcha";
  process.env.CAPTCHA_PROVIDER_FALLBACK = process.env.CAPTCHA_PROVIDER_FALLBACK || "nopecha_extension";
  process.env.CAPTCHA_PROVIDER_FAILOVER_ENABLED = process.env.CAPTCHA_PROVIDER_FAILOVER_ENABLED || "true";
  process.env.GOIANIA_ALLOW_REAL_EMISSION = "true";
  process.env.GOIANIA_ALLOW_REAL_PDF_CAPTURE = "true";
  process.env.SAFE_EMISSION_GUARD = process.env.SAFE_EMISSION_GUARD || "true";
}

async function login() {
  const requireAuth = String(process.env.ADMIN_REQUIRE_AUTH ?? "true").trim().toLowerCase() !== "false";
  const demoAuthEnabled = String(process.env.ADMIN_DEMO_AUTH_ENABLED ?? "false").trim().toLowerCase() === "true";
  const endpoint = requireAuth || !demoAuthEnabled
    ? `${API_BASE_URL}/api/v1/auth/login`
    : `${API_BASE_URL}/api/v1/auth/token`;
  const body = requireAuth || !demoAuthEnabled
    ? {
        username: process.env.ADMIN_AUTH_USERNAME ?? "admin",
        password: process.env.ADMIN_AUTH_PASSWORD ?? ""
      }
    : {
        sub: `goiania-phase22-${randomUUID()}`,
        email: "phase22@local.test",
        tenantId: OPERATIONAL_TENANT_ID,
        workspaceId: OPERATIONAL_WORKSPACE_ID,
        roles: ["ADMIN", "SYSTEM"]
      };
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "content-type": "application/json"
    },
    body: JSON.stringify(body)
  });

  if (!response.ok) {
    throw new Error(`Falha no login API (${endpoint}): ${response.status} ${await response.text()}`);
  }

  const payload = await response.json();
  if (!payload?.accessToken) {
    throw new Error("Token de acesso nao retornado pelo gateway");
  }
  return payload.accessToken;
}

async function createBatch(token, input) {
  return fetchJson(`${API_BASE_URL}/api/v1/admin/goiania/batch-consultations`, token, {
    method: "POST",
    body: JSON.stringify(input)
  });
}

async function getBatch(token, batchId) {
  return fetchJson(`${API_BASE_URL}/api/v1/admin/goiania/batch-consultations/${batchId}`, token);
}

async function waitForBatch(token, batchId, expectedCount, timeoutMs, pollIntervalMs) {
  const startedAt = Date.now();
  while (Date.now() - startedAt <= timeoutMs) {
    const batch = await getBatch(token, batchId);
    if (
      batch.totalConsultations >= expectedCount
      && batch.consultations.every((item) => TERMINAL_STATUSES.has(String(item.status)))
    ) {
      return batch;
    }
    await delay(pollIntervalMs);
  }

  throw new Error(`Timeout aguardando batch ${batchId}`);
}

async function getConsultation(token, consultationId) {
  return fetchJson(`${API_BASE_URL}/api/v1/consultations/${consultationId}`, token);
}

async function getConsultationPayloads(token, consultationId) {
  return fetchJson(`${API_BASE_URL}/api/v1/consultations/${consultationId}/payloads`, token);
}

async function getConsultationProtocol(token, consultationId) {
  return fetchJson(`${API_BASE_URL}/api/v1/consultations/${consultationId}/protocol`, token);
}

async function getConsultationCaptcha(token, consultationId) {
  return fetchJson(`${API_BASE_URL}/api/v1/consultations/${consultationId}/captcha`, token);
}

async function getConsultationPdf(token, consultationId) {
  return fetchJson(`${API_BASE_URL}/api/v1/consultations/${consultationId}/pdf`, token);
}

async function fetchEvidenceContent(token, consultationId, evidenceId) {
  const response = await fetch(
    `${API_BASE_URL}/api/v1/consultations/${consultationId}/evidences/${evidenceId}/content`,
    {
      headers: {
        authorization: `Bearer ${token}`
      }
    }
  );

  if (!response.ok) {
    throw new Error(
      `Falha ao baixar evidencia ${evidenceId} da consulta ${consultationId}: ${response.status}`
    );
  }

  return Buffer.from(await response.arrayBuffer());
}

async function exportConsultationArtifacts(input) {
  const {
    batchRoot,
    groupName,
    consultation,
    payloads,
    protocol,
    captcha,
    pdf,
    token
  } = input;
  const registrationDir = path.join(batchRoot, groupName, consultation.municipalRegistration);
  const tracesDir = path.join(registrationDir, "traces");
  const evidencesDir = path.join(registrationDir, "evidences");
  const duamDir = path.join(registrationDir, "duam");
  await fs.mkdir(tracesDir, { recursive: true });
  await fs.mkdir(evidencesDir, { recursive: true });
  await fs.mkdir(duamDir, { recursive: true });

  await fs.writeFile(path.join(registrationDir, "consultation.json"), JSON.stringify(consultation, null, 2), "utf8");
  await fs.writeFile(path.join(registrationDir, "payloads.json"), JSON.stringify(payloads, null, 2), "utf8");
  await fs.writeFile(path.join(tracesDir, "protocol.json"), JSON.stringify(protocol, null, 2), "utf8");
  await fs.writeFile(path.join(tracesDir, "captcha.json"), JSON.stringify(captcha, null, 2), "utf8");
  await fs.writeFile(path.join(tracesDir, "pdf.json"), JSON.stringify(pdf, null, 2), "utf8");
  await fs.writeFile(
    path.join(tracesDir, "network.json"),
    JSON.stringify(protocol.networkTraces || consultation.networkTraces || [], null, 2),
    "utf8"
  );

  const savedEvidenceFiles = [];
  const duamKey = normalizeNullableString(consultation.metadata?.duamKey);

  for (const evidence of consultation.evidences || []) {
    const content = await fetchEvidenceContent(token, consultation.id, evidence.id);
    const targetPath = buildEvidenceTargetPath({
      evidence,
      duamKey,
      registrationDir,
      evidencesDir,
      duamDir
    });
    await fs.mkdir(path.dirname(targetPath), { recursive: true });
    await fs.writeFile(targetPath, content);
    savedEvidenceFiles.push({
      evidenceId: evidence.id,
      evidenceType: evidence.evidenceType,
      targetPath,
      mimeType: evidence.mimeType
    });
  }

  const municipalDiagnostics = extractMunicipalDiagnostics(consultation, protocol);
  const eligibility = await analyzeDebtEligibility(savedEvidenceFiles);
  const classifiedStatus = classifyOperationalStatus({
    consultation,
    municipalDiagnostics,
    eligibility,
    savedEvidenceFiles
  });

  const summary = {
    consultationId: consultation.id,
    municipalRegistration: consultation.municipalRegistration,
    consultationStatus: consultation.status,
    classifiedStatus,
    errorMessage: consultation.errorMessage,
    ownerName: normalizeNullableString(
      consultation.metadata?.portalTributosContributorName
        || consultation.metadata?.ownerName
    ),
    selectedDueDate: normalizeNullableString(
      consultation.metadata?.selectedDueDate || consultation.metadata?.paymentDate
    ),
    duamKey,
    operationalFingerprintHash: normalizeNullableString(
      consultation.metadata?.operationalFingerprintHash
    ),
    debtsCount: Array.isArray(consultation.debts) ? consultation.debts.length : 0,
    enabledDebtsCount: eligibility.enabledCount,
    disabledDebtsCount: eligibility.disabledCount,
    htmlCaptured: savedEvidenceFiles.some((item) => item.evidenceType === "HTML_DUAM_CAPTURED"),
    pdfCaptured: savedEvidenceFiles.some((item) => item.evidenceType === "PDF_CAPTURED"),
    timeoutArtifacts: {
      screenshot: savedEvidenceFiles.some((item) => item.evidenceType === "SCREENSHOT_TIMEOUT"),
      html: savedEvidenceFiles.some((item) => item.evidenceType === "HTML_TIMEOUT"),
      har: savedEvidenceFiles.some((item) => item.evidenceType === "HAR_EXPORT")
    },
    evidenceCount: (consultation.evidences || []).length,
    protocolStepCount: (consultation.protocolSteps || []).length,
    networkTraceCount: (consultation.networkTraces || []).length,
    rawPayloadCount: payloads.length,
    captchaAttempts: Array.isArray(captcha.attempts) ? captcha.attempts.length : 0,
    municipalDiagnostics,
    files: savedEvidenceFiles.map((item) => item.targetPath)
  };

  await fs.writeFile(path.join(registrationDir, "metadata.json"), JSON.stringify(summary, null, 2), "utf8");
  return summary;
}

function buildEvidenceTargetPath(input) {
  const { evidence, duamKey, registrationDir, evidencesDir, duamDir } = input;
  const extension = mimeToExtension(evidence.mimeType);
  if (evidence.evidenceType === "HTML_DUAM_CAPTURED") {
    return path.join(duamDir, `${duamKey || evidence.id}${extension || ".html"}`);
  }
  if (evidence.evidenceType === "PDF_CAPTURED") {
    return path.join(duamDir, `${duamKey || evidence.id}${extension || ".pdf"}`);
  }
  if (evidence.evidenceType === "HTML_DEBTS_PAGE") {
    return path.join(registrationDir, `consulta${extension || ".html"}`);
  }
  if (evidence.evidenceType === "SCREENSHOT_DEBTS_PAGE") {
    return path.join(registrationDir, `consulta${extension || ".png"}`);
  }
  if (evidence.evidenceType === "HAR_EXPORT" || evidence.evidenceType === "TRACE_EXPORT") {
    return path.join(registrationDir, "traces", `${evidence.evidenceType.toLowerCase()}${extension || ".json"}`);
  }
  return path.join(evidencesDir, `${evidence.evidenceType.toLowerCase()}__${evidence.id}${extension}`);
}

function mimeToExtension(mimeType) {
  const normalized = String(mimeType || "").toLowerCase();
  if (normalized.includes("pdf")) {
    return ".pdf";
  }
  if (normalized.includes("html")) {
    return ".html";
  }
  if (normalized.includes("json")) {
    return ".json";
  }
  if (normalized.includes("png")) {
    return ".png";
  }
  if (normalized.includes("jpeg")) {
    return ".jpg";
  }
  if (normalized.includes("zip")) {
    return ".zip";
  }
  return "";
}

async function analyzeDebtEligibility(savedEvidenceFiles) {
  const consultationHtml = savedEvidenceFiles.find((item) => item.targetPath.endsWith("consulta.html"));
  if (!consultationHtml || !fsSync.existsSync(consultationHtml.targetPath)) {
    return { enabledCount: 0, disabledCount: 0, totalCheckboxes: 0 };
  }

  const html = await fs.readFile(consultationHtml.targetPath, "utf8");
  const checkboxes = Array.from(html.matchAll(/<input[^>]+type="checkbox"[^>]*>/gi)).map((match) => match[0]);
  const disabledCount = checkboxes.filter((value) => /\sdisabled(?:=|>|\s)/i.test(value)).length;
  return {
    totalCheckboxes: checkboxes.length,
    enabledCount: Math.max(0, checkboxes.length - disabledCount),
    disabledCount
  };
}

function classifyOperationalStatus(input) {
  const { consultation, municipalDiagnostics, eligibility, savedEvidenceFiles } = input;
  if (consultation.status === "TIMEOUT") {
    return "FAILED_TIMEOUT_CONFIRMED";
  }
  if (municipalDiagnostics.classification === "MUNICIPAL_TEMPORARY_FAILURE") {
    return "MUNICIPAL_TEMPORARY_FAILURE";
  }
  if (!consultation.errorMessage && Array.isArray(consultation.debts) && consultation.debts.length === 0) {
    return "SUCCESS_NO_DEBTS_CONFIRMED";
  }
  if (savedEvidenceFiles.some((item) => item.evidenceType === "PDF_CAPTURED")) {
    return "SUCCESS_PDF_DUAM_CAPTURED";
  }
  if (savedEvidenceFiles.some((item) => item.evidenceType === "HTML_DUAM_CAPTURED")) {
    return "SUCCESS_HTML_DUAM_CAPTURED";
  }
  if (Array.isArray(consultation.debts) && consultation.debts.length > 0 && eligibility.enabledCount === 0) {
    return "SUCCESS_WITH_DEBTS_NOT_EMISSIBLE";
  }
  return "FAILED_UNKNOWN";
}

function extractMunicipalDiagnostics(consultation, protocol) {
  const traces = protocol.networkTraces || consultation.networkTraces || [];
  const responseTrace = [...traces]
    .reverse()
    .find((trace) => String(trace.requestUrl || "").includes("DataActionConsultaDebitos"));
  const responsePayload = parseResponsePreview(responseTrace?.responseBodyPreview);
  const data = ensureObject(responsePayload?.data);
  const dadosDebitos = ensureObject(data.DadosDebitos);
  const message = normalizeNullableString(
    data.Mensagem
      || dadosDebitos.Mensagem
      || consultation.errorMessage
  );
  return {
    message,
    responseUrl: responseTrace?.requestUrl || null,
    responseStatus: responseTrace?.responseStatus ?? null,
    classification:
      message && (
        /estamos tendo dificuldades em obter a listagem de debitos/i.test(stripAccents(message))
        || /portal de goiania indisponivel/i.test(stripAccents(message))
        || /service unavailable/i.test(stripAccents(message))
        || /http error 503/i.test(stripAccents(message))
      )
        ? "MUNICIPAL_TEMPORARY_FAILURE"
        : null
  };
}

function toSummaryRow(item) {
  return {
    municipalRegistration: item.municipalRegistration,
    consultationId: item.consultationId,
    consultationStatus: item.consultationStatus,
    classifiedStatus: item.classifiedStatus,
    debtsCount: item.debtsCount,
    enabledDebtsCount: item.enabledDebtsCount,
    disabledDebtsCount: item.disabledDebtsCount,
    htmlCaptured: item.htmlCaptured,
    pdfCaptured: item.pdfCaptured,
    duamKey: item.duamKey,
    operationalFingerprintHash: item.operationalFingerprintHash,
    evidenceCount: item.evidenceCount,
    protocolStepCount: item.protocolStepCount,
    networkTraceCount: item.networkTraceCount
  };
}

function renderPhaseReport(summary) {
  const focused = summary.focusedResult;
  const regressionLines = summary.regressionResults
    .map((item) => `- ${item.municipalRegistration}: ${item.classifiedStatus} | dividas=${item.debtsCount} | html=${item.htmlCaptured} | pdf=${item.pdfCaptured}`)
    .join("\n");

  return [
    "# RELATORIO_FASE_22_REPROCESSAMENTO_5776686_E_PERSISTENCIA_BANCO",
    "",
    `Data: ${summary.generatedAt}`,
    `Base local: ${summary.batchRoot}`,
    "",
    "## Reprocessamento 5776686",
    "",
    `- Reprocessada: ${focused ? "SIM" : "NAO"}`,
    `- Status final: ${focused?.classifiedStatus || "NAO EXECUTADO"}`,
    `- Status da consultation: ${focused?.consultationStatus || "NAO EXECUTADO"}`,
    `- Motivo: ${focused?.errorMessage || focused?.municipalDiagnostics?.message || "sem erro terminal"}`,
    `- HTML salvo: ${focused?.htmlCaptured ? "SIM" : "NAO"}`,
    `- PDF salvo: ${focused?.pdfCaptured ? "SIM" : "NAO"}`,
    `- Evidencias: ${focused?.evidenceCount ?? 0}`,
    `- Protocol steps: ${focused?.protocolStepCount ?? 0}`,
    `- Network traces: ${focused?.networkTraceCount ?? 0}`,
    "",
    "## Regressao",
    "",
    regressionLines || "- nenhuma",
    "",
    `Pode iniciar lote completo? ${canStartFullBatch(summary) ? "SIM" : "NAO"}`,
    ""
  ].join("\n");
}

function renderPersistenceReport(summary) {
  const allResults = [
    ...(summary.focusedResult ? [summary.focusedResult] : []),
    ...summary.regressionResults
  ];

  return [
    "# PERSISTENCIA_OFICIAL_CONSULTAS_GOIANIA",
    "",
    "## Caminho oficial",
    "",
    "- O processamento foi iniciado por `POST /api/v1/admin/goiania/batch-consultations`.",
    "- O acompanhamento foi feito por `GET /api/v1/admin/goiania/batch-consultations/:batchId`.",
    "- O runner da fase 22 nao depende de Prisma direto no host para criar ou acompanhar consultas.",
    "",
    "## Consultas exportadas",
    "",
    ...allResults.map((item) =>
      `- ${item.municipalRegistration}: consultation=${item.consultationId} | status=${item.consultationStatus} | classificacao=${item.classifiedStatus} | payloads=${item.rawPayloadCount} | evidencias=${item.evidenceCount} | protocol=${item.protocolStepCount} | hash=${item.operationalFingerprintHash || "n/a"}`
    ),
    ""
  ].join("\n");
}

function renderReprocessReport(summary) {
  const focused = summary.focusedResult;
  return [
    "# REPROCESSAMENTO_5776686_DIAGNOSTICO",
    "",
    `ConsultationId: ${focused?.consultationId || "nao executado"}`,
    `Status da consultation: ${focused?.consultationStatus || "nao executado"}`,
    `Status classificado: ${focused?.classifiedStatus || "nao executado"}`,
    `Mensagem municipal: ${focused?.municipalDiagnostics?.message || "nenhuma"}`,
    `Erro final: ${focused?.errorMessage || "nenhum"}`,
    `HTML salvo: ${focused?.htmlCaptured ? "SIM" : "NAO"}`,
    `PDF salvo: ${focused?.pdfCaptured ? "SIM" : "NAO"}`,
    `Timeout screenshot: ${focused?.timeoutArtifacts?.screenshot ? "SIM" : "NAO"}`,
    `Timeout HTML: ${focused?.timeoutArtifacts?.html ? "SIM" : "NAO"}`,
    `HAR salvo: ${focused?.timeoutArtifacts?.har ? "SIM" : "NAO"}`,
    `Protocol steps: ${focused?.protocolStepCount ?? 0}`,
    `Network traces: ${focused?.networkTraceCount ?? 0}`,
    ""
  ].join("\n");
}

function canStartFullBatch(summary) {
  const focusedOk = summary.focusedResult
    && summary.focusedResult.classifiedStatus !== "FAILED_UNKNOWN";
  const regressionsOk = summary.regressionResults.every((item) =>
    ["SUCCESS_HTML_DUAM_CAPTURED", "SUCCESS_PDF_DUAM_CAPTURED", "SUCCESS_NO_DEBTS_CONFIRMED"].includes(item.classifiedStatus)
  );
  return Boolean(focusedOk && regressionsOk);
}

async function fetchJson(url, token, init = {}) {
  const response = await fetch(url, {
    ...init,
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
      ...(init.headers || {})
    }
  });

  if (!response.ok) {
    throw new Error(`${response.status} ${response.statusText} ao chamar ${url}: ${await response.text()}`);
  }

  return response.json();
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

function ensureObject(value) {
  return value && typeof value === "object" ? value : {};
}

function normalizeNullableString(value) {
  const normalized = String(value ?? "").trim();
  return normalized || null;
}

function stripAccents(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function getBrazilDateStamp() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(new Date());
  const map = Object.fromEntries(
    parts
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, part.value])
  );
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

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

main().catch((error) => {
  const message = error instanceof Error ? error.stack || error.message : String(error);
  console.error(`[goiania-phase22-official-batch] ${message}`);
  process.exitCode = 1;
});
