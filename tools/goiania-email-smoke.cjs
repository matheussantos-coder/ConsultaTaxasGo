const fs = require("node:fs/promises");
const fsSync = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

loadEnvFile(path.join(process.cwd(), ".env"));

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001";
const EXPECTED_RECIPIENT = "matheus.santos@imobi.tech";
const OUTPUT_ROOT = path.join(process.cwd(), "storage", "smokes", "goiania-email");

async function main() {
  const artifactDir = buildArtifactDir(new Date());
  await fs.mkdir(artifactDir, { recursive: true });

  const metadata = {
    generatedAt: new Date().toISOString(),
    apiBaseUrl: API_BASE_URL,
    requiredEnv: {
      EMAIL_ATTACH_GUIDES: "true",
      EMAIL_REQUIRE_PDF_ATTACHMENT: "true",
      EMAIL_SEND_ONLY_WHEN_DEBTS: "true",
      EMAIL_ALLOW_REAL_RECIPIENTS: "false",
      EMAIL_TEST_MODE: "true",
      EMAIL_TEST_RECIPIENT: EXPECTED_RECIPIENT,
      EMAIL_DELIVERY_MODE: "real",
      EMAIL_REAL_SEND_ENABLED: "true",
      GOIANIA_ALLOW_REAL_EMISSION: "true",
      GOIANIA_ALLOW_REAL_PDF_CAPTURE: "true"
    }
  };
  await writeJson(path.join(artifactDir, "metadata.json"), metadata);

  let summary = null;

  try {
    const envSnapshot = validatePreconditions();
    const consultation = resolveConsultationCandidate();
    await writeJson(path.join(artifactDir, "consultation-selected.json"), maskDeep(consultation));

    const consultationPdfValidation = await validatePdfEvidencePath(consultation.pdfEvidencePath);
    await writeJson(path.join(artifactDir, "pdf-validation.json"), maskDeep(consultationPdfValidation));
    if (!consultationPdfValidation.valid) {
      throw classifyError(
        consultationPdfValidation.reason === "INVALID_PDF_HEADER" ? "PDF_INVALID" : "NO_VALID_PDF_CAPTURED",
        consultationPdfValidation.reason
      );
    }

    const dispatchContext = resolveDispatchContext(consultation);

    const accessToken = await login({
      tenantId: consultation.tenantId,
      workspaceId: consultation.workspaceId
    });

    const createResponse = await createDispatch(accessToken, dispatchContext.clientId, consultation.consultationId);
    const attachmentsValidation = Array.isArray(createResponse.dispatch?.metadata?.attachmentsValidation)
      ? createResponse.dispatch.metadata.attachmentsValidation
      : [];
    const attachments = Array.isArray(createResponse.attachments) ? createResponse.attachments : [];

    await writeJson(path.join(artifactDir, "attachments-validation.json"), maskDeep(attachmentsValidation));

    const emailPayload = buildEmailPayload({
      consultation,
      dispatchContext,
      attachments,
      dispatch: createResponse.dispatch
    });
    await writeJson(path.join(artifactDir, "email-payload.json"), maskDeep(emailPayload));
    await fs.writeFile(path.join(artifactDir, "email-subject.txt"), createResponse.dispatch?.subject ?? "", "utf8");
    await fs.writeFile(path.join(artifactDir, "rendered-email.html"), createResponse.dispatch?.bodyHtml ?? "", "utf8");
    await fs.writeFile(path.join(artifactDir, "rendered-email.txt"), createResponse.dispatch?.bodyText ?? "", "utf8");

    const pdfValidation = await validatePdfAttachment({
      attachments,
      consultation
    });

    if (!pdfValidation.valid) {
      throw classifyError(pdfValidation.reason === "INVALID_PDF_HEADER" ? "PDF_INVALID" : "NO_VALID_PDF_CAPTURED", pdfValidation.reason);
    }

    const sendResponse = await sendDispatch(accessToken, createResponse.dispatch.id);
    await writeJson(path.join(artifactDir, "smtp-response.json"), maskDeep(sendResponse));

    const pollResponse = await pollStatus(accessToken, createResponse.dispatch.id).catch((error) => ({
      error: error instanceof Error ? error.message : String(error)
    }));

    const dispatchRecord = fetchDispatchValidation(createResponse.dispatch.id);
    await writeJson(path.join(artifactDir, "dispatch-result.json"), maskDeep({
      dispatch: dispatchRecord.dispatch,
      attachments: dispatchRecord.attachments,
      events: dispatchRecord.events,
      pollResponse
    }));

    const providerAcceptedEvent =
      dispatchRecord.events.find((event) => event.eventType === "PROVIDER_ACCEPTED")
      ?? sendResponse.events?.find((event) => event.eventType === "PROVIDER_ACCEPTED")
      ?? null;
    const effectiveRecipients = Array.isArray(sendResponse.effectiveRecipients)
      ? sendResponse.effectiveRecipients
      : extractEffectiveRecipients(dispatchRecord.events);
    const accepted = dispatchRecord.dispatch.providerHttpStatus === 201 || dispatchRecord.dispatch.providerHttpStatus === 202;
    const rejected = !accepted;

    summary = {
      status: accepted
        && consultation.debts.length > 0
        && pdfValidation.valid
        && attachments.length > 0
        && Boolean(dispatchRecord.dispatch.providerMessageId)
        && effectiveRecipients.length === 1
        && effectiveRecipients[0] === EXPECTED_RECIPIENT
        ? "SUCCESS"
        : "FAIL",
      classification: accepted ? null : "EMAIL_PROVIDER_REJECTED",
      preconditions: envSnapshot,
      consultationFound: true,
      consultationId: consultation.consultationId,
      provider: consultation.providerCode,
      debts: consultation.debts.length,
      pdfFound: pdfValidation.found,
      pdfValid: pdfValidation.valid,
      pdfPath: pdfValidation.resolvedPath,
      templateHtmlGenerated: Boolean((createResponse.dispatch?.bodyHtml ?? "").trim()),
      attachmentsCount: attachments.length,
      sendExecuted: true,
      providerName: dispatchRecord.dispatch.providerName,
      httpStatus: dispatchRecord.dispatch.providerHttpStatus,
      providerMessageId: dispatchRecord.dispatch.providerMessageId,
      accepted,
      rejected,
      recipientOriginal: dispatchContext.contactEmail,
      recipientEffective: effectiveRecipients,
      dispatchId: dispatchRecord.dispatch.id,
      dispatchStatus: dispatchRecord.dispatch.status,
      emailDispatchRecord: {
        dispatchId: dispatchRecord.dispatch.id,
        status: dispatchRecord.dispatch.status,
        recipientEffective: effectiveRecipients,
        attachmentsCount: dispatchRecord.attachments.length,
        providerMessageId: dispatchRecord.dispatch.providerMessageId
      },
      artifactDir,
      failures: accepted ? [] : [dispatchRecord.dispatch.lastErrorCode ?? "EMAIL_PROVIDER_REJECTED"],
      limitations: pollResponse?.error ? [pollResponse.error] : []
    };
  } catch (error) {
    const classified = normalizeFailure(error);
    summary = {
      status: "FAIL",
      classification: classified.classification,
      preconditions: classified.preconditions ?? null,
      consultationFound: classified.consultationFound ?? false,
      consultationId: classified.consultationId ?? null,
      provider: "goiania",
      debts: classified.debts ?? 0,
      pdfFound: classified.pdfFound ?? false,
      pdfValid: classified.pdfValid ?? false,
      pdfPath: classified.pdfPath ?? null,
      templateHtmlGenerated: classified.templateHtmlGenerated ?? false,
      attachmentsCount: classified.attachmentsCount ?? 0,
      sendExecuted: classified.sendExecuted ?? false,
      providerName: classified.providerName ?? "locaweb",
      httpStatus: classified.httpStatus ?? null,
      providerMessageId: classified.providerMessageId ?? null,
      accepted: false,
      rejected: true,
      recipientOriginal: classified.recipientOriginal ?? null,
      recipientEffective: classified.recipientEffective ?? [],
      dispatchId: classified.dispatchId ?? null,
      dispatchStatus: classified.dispatchStatus ?? null,
      emailDispatchRecord: classified.emailDispatchRecord ?? null,
      artifactDir,
      failures: [classified.message],
      limitations: classified.limitations ?? []
    };
  }

  await writeJson(path.join(artifactDir, "smoke-summary.json"), maskDeep(summary));
  process.stdout.write(`${JSON.stringify(maskDeep(summary), null, 2)}\n`);
  if (summary.status !== "SUCCESS") {
    process.exitCode = 1;
  }
}

function validatePreconditions() {
  const required = {
    EMAIL_ATTACH_GUIDES: "true",
    EMAIL_REQUIRE_PDF_ATTACHMENT: "true",
    EMAIL_SEND_ONLY_WHEN_DEBTS: "true",
    EMAIL_ALLOW_REAL_RECIPIENTS: "false",
    EMAIL_TEST_MODE: "true",
    EMAIL_TEST_RECIPIENT: EXPECTED_RECIPIENT,
    EMAIL_DELIVERY_MODE: "real",
    EMAIL_REAL_SEND_ENABLED: "true",
    GOIANIA_ALLOW_REAL_EMISSION: "true",
    GOIANIA_ALLOW_REAL_PDF_CAPTURE: "true"
  };

  for (const [key, expectedValue] of Object.entries(required)) {
    if ((process.env[key] ?? "").trim() !== expectedValue) {
      throw classifyError("ENV_MISSING", `ENV_INVALID_${key}`);
    }
  }

  const containerEnv = readContainerEnv("fiscal-gateway-api");
  for (const [key, expectedValue] of Object.entries(required)) {
    if ((containerEnv[key] ?? "").trim() !== expectedValue) {
      throw classifyError("ENV_MISSING", `CONTAINER_ENV_INVALID_${key}`);
    }
  }

  return {
    ...required
  };
}

function resolveConsultationCandidate() {
  const consultation = runSqlJson(`
    select row_to_json(t)
    from (
      select
        c.id as "consultationId",
        c."tenantId" as "tenantId",
        c."workspaceId" as "workspaceId",
        c."providerId" as "providerId",
        p.code as "providerCode",
        p.name as "providerName",
        c."municipalRegistration" as "municipalRegistration",
        c.status as "status",
        c."requestedAt" as "requestedAt",
        pdf.id as "pdfEvidenceId",
        pdf."filePath" as "pdfEvidencePath",
        (
          select coalesce(json_agg(d order by d."dueDate" asc, d."createdAt" asc), '[]'::json)
          from (
            select
              nd.id,
              nd."debtType",
              nd."debtYear",
              nd."debtReference",
              nd."totalAmount",
              nd."dueDate",
              nd.metadata,
              nd."createdAt"
            from "NormalizedDebt" nd
            where nd."consultationId" = c.id
          ) d
        ) as debts
      from "Consultation" c
      inner join "Provider" p on p.id = c."providerId"
      inner join lateral (
        select e.id, e."filePath"
        from "ConsultationEvidence" e
        where e."consultationId" = c.id
          and e."evidenceType" = 'PDF_CAPTURED'
        order by e."createdAt" desc
        limit 1
      ) pdf on true
      where p.code = 'goiania'
        and c.status = 'SUCCESS'
        and exists (
          select 1
          from "NormalizedDebt" nd
          where nd."consultationId" = c.id
        )
      order by c."requestedAt" desc
      limit 1
    ) t;
  `);

  if (!consultation) {
    throw classifyError("NO_GOIANIA_CONSULTATION_WITH_DEBTS", "Nenhuma consultation Goiânia SUCCESS com débitos, cliente resolvível e PDF real foi encontrada");
  }

  return consultation;
}

function resolveDispatchContext(consultation) {
  const dispatchContext = runSqlJson(`
    select row_to_json(t)
    from (
      select
        cl.id as "clientId",
        cl.name as "clientName",
        cl.document as "clientDocument",
        contact.id as "contactId",
        contact.email as "contactEmail"
      from "ClientProviderAccount" cpa
      inner join "Client" cl
        on cl.id = cpa."clientId"
       and cl.status = 'ACTIVE'
      inner join lateral (
        select cc.id, cc.email
        from "ClientContact" cc
        where cc."clientId" = cl.id
          and cc."isActive" = true
        order by cc."isPrimary" desc, cc."isBilling" desc, cc."createdAt" asc
        limit 1
      ) contact on true
      where cpa."tenantId" = '${escapeSql(consultation.tenantId)}'
        and cpa."workspaceId" = '${escapeSql(consultation.workspaceId)}'
        and cpa."providerId" = '${escapeSql(consultation.providerId)}'
        and cpa."municipalRegistration" = '${escapeSql(consultation.municipalRegistration)}'
        and cpa.status = 'ACTIVE'
      limit 1
    ) t;
  `);

  if (!dispatchContext) {
    throw Object.assign(
      classifyError("DISPATCH_ERROR", "CLIENT_PROVIDER_ACCOUNT_OR_ACTIVE_CONTACT_NOT_FOUND"),
      {
        consultationFound: true,
        consultationId: consultation.consultationId,
        debts: Array.isArray(consultation.debts) ? consultation.debts.length : 0,
        pdfFound: true,
        pdfValid: true,
        pdfPath: consultation.pdfEvidencePath,
        providerName: consultation.providerCode
      }
    );
  }

  return dispatchContext;
}

async function login(context) {
  const response = await fetch(`${API_BASE_URL}/api/v1/auth/token`, {
    method: "POST",
    headers: {
      "content-type": "application/json"
    },
    body: JSON.stringify({
      sub: "smoke-goiania-email-real",
      email: EXPECTED_RECIPIENT,
      tenantId: context.tenantId,
      workspaceId: context.workspaceId,
      roles: ["ADMIN", "SYSTEM"]
    })
  });

  if (!response.ok) {
    throw classifyError("DISPATCH_ERROR", `Falha ao autenticar no gateway: ${response.status}`);
  }

  const payload = await response.json();
  return payload.accessToken;
}

async function createDispatch(token, clientId, consultationId) {
  return fetchJson(`${API_BASE_URL}/api/v1/email-dispatches/dry-run`, token, {
    method: "POST",
    headers: {
      "x-correlation-id": `goiania-email-smoke-${Date.now()}`
    },
    body: JSON.stringify({
      clientId,
      consultationId,
      templateKey: "municipal_debts_found",
      includeAttachments: true
    })
  });
}

async function sendDispatch(token, dispatchId) {
  return fetchJson(`${API_BASE_URL}/api/v1/email-dispatches/${dispatchId}/send`, token, {
    method: "POST",
    body: JSON.stringify({})
  });
}

async function pollStatus(token, dispatchId) {
  return fetchJson(`${API_BASE_URL}/api/v1/email-dispatches/${dispatchId}/poll-status`, token, {
    method: "POST",
    body: JSON.stringify({})
  });
}

async function fetchJson(url, token, init = {}) {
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
    throw classifyError("DISPATCH_ERROR", payload?.message ?? `Falha HTTP ${response.status}`);
  }
  return payload;
}

function fetchDispatchValidation(dispatchId) {
  const dispatch = runSqlJson(`
    select row_to_json(t)
    from (
      select
        id,
        status,
        "providerName",
        "providerHttpStatus",
        "providerLocation",
        "providerMessageId",
        "dispatchedAt",
        "acceptedAt",
        "failedAt",
        "lastErrorCode",
        "lastErrorMessage",
        metadata
      from "EmailDispatch"
      where id = '${escapeSql(dispatchId)}'
      limit 1
    ) t;
  `);

  if (!dispatch) {
    throw classifyError("DISPATCH_ERROR", "Dispatch nao encontrado no banco");
  }

  const attachments = runSqlJson(`
    select coalesce(json_agg(t order by t."createdAt" asc), '[]'::json)
    from (
      select
        id,
        "fileName",
        "filePath",
        "mimeType",
        "attachStatus",
        "providerAttachmentRef",
        metadata,
        "createdAt"
      from "EmailAttachment"
      where "emailDispatchId" = '${escapeSql(dispatchId)}'
    ) t;
  `) ?? [];

  const events = runSqlJson(`
    select coalesce(json_agg(t order by t."eventAt" asc, t."createdAt" asc), '[]'::json)
    from (
      select
        id,
        "providerMessageId",
        "eventType",
        "eventAt",
        source,
        payload,
        "createdAt"
      from "EmailEvent"
      where "emailDispatchId" = '${escapeSql(dispatchId)}'
    ) t;
  `) ?? [];

  return { dispatch, attachments, events };
}

function buildEmailPayload(input) {
  return {
    providerCode: input.consultation.providerCode,
    municipalityName: input.consultation.providerName,
    taxpayerName: input.dispatchContext.clientName,
    documentMasked: maskDocument(input.dispatchContext.clientDocument),
    consultationId: input.consultation.consultationId,
    generatedAt: input.consultation.requestedAt,
    debts: (input.consultation.debts ?? []).map((debt) => ({
      debtType: debt.debtType,
      year: debt.debtYear,
      reference: debt.debtReference,
      dueDate: debt.dueDate,
      amount: Number(debt.totalAmount),
      municipalIdentifier: debt.metadata?.municipalKey ?? debt.debtReference
    })),
    totalAmount: (input.consultation.debts ?? []).reduce((sum, debt) => sum + Number(debt.totalAmount ?? 0), 0),
    attachments: input.attachments.map((attachment) => ({
      filename: attachment.fileName,
      path: attachment.filePath,
      contentType: attachment.mimeType,
      source: attachment.metadata?.source ?? null
    })),
    subject: input.dispatch?.subject ?? null
  };
}

async function validatePdfAttachment(input) {
  const attachment = (input.attachments ?? []).find((item) => item.mimeType === "application/pdf") ?? null;
  if (!attachment) {
    return {
      found: false,
      valid: false,
      reason: "MISSING_PDF",
      originalPath: null,
      resolvedPath: null,
      sizeBytes: 0,
      header: null
    };
  }

  const candidates = buildPdfCandidates(attachment.filePath, input.consultation.pdfEvidencePath);
  for (const candidate of candidates) {
    const result = await readPdfHeader(candidate);
    if (!result.exists) {
      continue;
    }
    return {
      found: true,
      valid: result.header === "%PDF",
      reason: result.header === "%PDF" ? "VALID_PDF" : "INVALID_PDF_HEADER",
      originalPath: attachment.filePath,
      resolvedPath: candidate,
      sizeBytes: result.sizeBytes,
      header: result.header
    };
  }

  return {
    found: false,
    valid: false,
    reason: "FILE_NOT_FOUND",
    originalPath: attachment.filePath,
    resolvedPath: null,
    sizeBytes: 0,
    header: null
  };
}

async function validatePdfEvidencePath(evidencePath) {
  const candidates = buildPdfCandidates(evidencePath, evidencePath);
  for (const candidate of candidates) {
    const result = await readPdfHeader(candidate);
    if (!result.exists) {
      continue;
    }
    return {
      found: true,
      valid: result.header === "%PDF",
      reason: result.header === "%PDF" ? "VALID_PDF" : "INVALID_PDF_HEADER",
      originalPath: evidencePath,
      resolvedPath: candidate,
      sizeBytes: result.sizeBytes,
      header: result.header
    };
  }

  return {
    found: false,
    valid: false,
    reason: "FILE_NOT_FOUND",
    originalPath: evidencePath,
    resolvedPath: null,
    sizeBytes: 0,
    header: null
  };
}

function buildPdfCandidates(attachmentPath, evidencePath) {
  const values = [attachmentPath, evidencePath].filter((value, index, array) => typeof value === "string" && value && array.indexOf(value) === index);
  const candidates = [];
  for (const value of values) {
    candidates.push(value);
    candidates.push(path.resolve(process.cwd(), value));
    candidates.push(path.resolve(process.cwd(), "storage", "evidences", "goiania", path.basename(value)));
    candidates.push(`/app/storage/evidences/goiania/${path.basename(value)}`);
  }
  return [...new Set(candidates)];
}

async function readPdfHeader(filePath) {
  if (filePath.startsWith("/app/")) {
    const result = spawnSync("docker", ["exec", "fiscal-gateway-api", "sh", "-lc", `wc -c < '${filePath}' && head -c 4 '${filePath}'`], {
      encoding: "utf8"
    });
    if (result.status !== 0) {
      return { exists: false, sizeBytes: 0, header: null };
    }
    const lines = result.stdout.split(/\r?\n/u).filter(Boolean);
    const sizeBytes = Number(lines[0] ?? "0");
    const header = (lines[1] ?? "").trim();
    return { exists: true, sizeBytes, header };
  }

  if (!fsSync.existsSync(filePath)) {
    return { exists: false, sizeBytes: 0, header: null };
  }

  const stats = fsSync.statSync(filePath);
  if (!stats.isFile() || stats.size <= 0) {
    return { exists: true, sizeBytes: Number(stats.size || 0), header: null };
  }

  const handle = fsSync.openSync(filePath, "r");
  try {
    const headerBuffer = Buffer.alloc(4);
    fsSync.readSync(handle, headerBuffer, 0, headerBuffer.length, 0);
    return {
      exists: true,
      sizeBytes: stats.size,
      header: headerBuffer.toString("utf8")
    };
  } finally {
    fsSync.closeSync(handle);
  }
}

function extractEffectiveRecipients(events) {
  const recipients = [];
  for (const event of events ?? []) {
    const values = event.payload?.effectiveRecipients;
    if (Array.isArray(values)) {
      recipients.push(...values);
    }
  }
  return [...new Set(recipients)];
}

function readContainerEnv(containerName) {
  const result = spawnSync("docker", ["exec", containerName, "printenv"], {
    encoding: "utf8"
  });
  if (result.status !== 0) {
    throw classifyError("ENV_MISSING", `Falha ao ler env do container ${containerName}`);
  }

  return Object.fromEntries(
    result.stdout
      .split(/\r?\n/u)
      .filter(Boolean)
      .map((line) => {
        const separatorIndex = line.indexOf("=");
        return [line.slice(0, separatorIndex), line.slice(separatorIndex + 1)];
      })
  );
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
    throw classifyError("DISPATCH_ERROR", result.stderr.trim() || "Falha ao consultar banco");
  }

  const output = result.stdout.trim();
  if (!output) {
    return null;
  }

  return JSON.parse(output);
}

function classifyError(classification, message) {
  const error = new Error(message);
  error.classification = classification;
  return error;
}

function normalizeFailure(error) {
  if (error && typeof error === "object" && "classification" in error) {
    return Object.assign({
      classification: error.classification,
      message: error.message ?? String(error)
    }, error);
  }

  const message = error instanceof Error ? error.message : String(error);
  if (message.includes("BLOCKED_MISSING_PDF_ATTACHMENT")) {
    return { classification: "NO_VALID_PDF_CAPTURED", message };
  }
  if (message.includes("LOCAWEB_SMTP")) {
    return { classification: "SMTP_CONFIG_ERROR", message };
  }
  return { classification: "DISPATCH_ERROR", message };
}

function buildArtifactDir(date) {
  const day = date.toISOString().slice(0, 10);
  const time = date.toISOString().slice(11, 19).replaceAll(":", "");
  return path.join(OUTPUT_ROOT, day, time);
}

async function writeJson(filePath, payload) {
  await fs.writeFile(filePath, JSON.stringify(payload, null, 2), "utf8");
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

function escapeSql(value) {
  return String(value).replaceAll("'", "''");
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
  return value.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/giu, "***@***");
}

function maskDocument(value) {
  const digits = String(value ?? "").replace(/\D/g, "");
  if (digits.length === 14) {
    return `${digits.slice(0, 2)}.***.***/****-${digits.slice(-2)}`;
  }
  if (digits.length === 11) {
    return `${digits.slice(0, 3)}.***.***-${digits.slice(-2)}`;
  }
  return digits;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack || error.message : error);
  process.exitCode = 1;
});
