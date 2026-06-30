import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { LocawebSmtpClient } from "../../apps/fiscal-gateway-api/src/modules/email/locaweb-smtp.client";
import { EmailTemplateService } from "../../apps/fiscal-gateway-api/src/modules/email/email-template.service";
import { buildLocawebBody } from "../../apps/fiscal-gateway-api/src/modules/email/locaweb-mime-message.util";

type JsonRecord = Record<string, unknown>;

function loadEnvFile() {
  const envPath = path.resolve(process.cwd(), ".env");
  if (!fs.existsSync(envPath)) {
    return;
  }

  const source = fs.readFileSync(envPath, "utf8");
  for (const rawLine of source.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }

    const separatorIndex = line.indexOf("=");
    if (separatorIndex <= 0) {
      continue;
    }

    const key = line.slice(0, separatorIndex).trim();
    if (!key || process.env[key] !== undefined) {
      continue;
    }

    let value = line.slice(separatorIndex + 1).trim();
    if (
      (value.startsWith("\"") && value.endsWith("\"")) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1).trim();
    }

    process.env[key] = value;
  }
}

function requireSafeTestMode() {
  if ((process.env.EMAIL_TEST_MODE ?? "").trim().toLowerCase() !== "true") {
    throw new Error("EMAIL_TEST_MODE_MUST_BE_TRUE");
  }
  if ((process.env.EMAIL_ALLOW_REAL_RECIPIENTS ?? "").trim().toLowerCase() !== "false") {
    throw new Error("EMAIL_ALLOW_REAL_RECIPIENTS_MUST_BE_FALSE");
  }
  if (!process.env.EMAIL_TEST_RECIPIENT?.trim()) {
    throw new Error("EMAIL_TEST_RECIPIENT_NOT_CONFIGURED");
  }
  if ((process.env.EMAIL_DELIVERY_MODE ?? "").trim().toLowerCase() !== "real") {
    throw new Error("EMAIL_DELIVERY_MODE_MUST_BE_REAL");
  }
  if ((process.env.EMAIL_REAL_SEND_ENABLED ?? "").trim().toLowerCase() !== "true") {
    throw new Error("EMAIL_REAL_SEND_ENABLED_MUST_BE_TRUE");
  }
  if (!process.env.EMAIL_FROM_ADDRESS?.trim()) {
    throw new Error("EMAIL_FROM_ADDRESS_NOT_CONFIGURED");
  }
  if (!process.env.LOCAWEB_SMTP_TOKEN?.trim()) {
    throw new Error("LOCAWEB_SMTP_TOKEN_NOT_CONFIGURED");
  }
}

function maskEmail(value: string) {
  return value.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/giu, (email) => {
    const [localPart, domain] = email.split("@");
    if (!domain) {
      return "***";
    }

    const visible = localPart.slice(0, 2);
    return `${visible}${"*".repeat(Math.max(localPart.length - 2, 1))}@${domain}`;
  });
}

function safeFileLabel(filePath: string) {
  return path.basename(filePath);
}

function mapProviderDeliveryStage(status: string | null | undefined) {
  switch ((status ?? "").trim().toLowerCase()) {
    case "accepted":
    case "aceito":
      return "PROVIDER_ACCEPTED";
    case "queued":
    case "enfileirado":
      return "PROVIDER_QUEUED";
    case "sent":
    case "enviado":
      return "PROVIDER_SENT";
    case "delivered":
    case "entregue":
      return "PROVIDER_DELIVERED";
    case "bounce":
    case "bounced":
      return "PROVIDER_BOUNCED";
    case "rejected":
    case "rejeitado":
    case "recusado":
      return "PROVIDER_REJECTED";
    case "dropped":
    case "descartado":
      return "PROVIDER_DROPPED";
    default:
      return "PROVIDER_STATUS_UNKNOWN";
  }
}

function sha256File(filePath: string) {
  return createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function resolveRealPdfPath() {
  const explicit = process.env.EMAIL_TEST_REAL_PDF_PATH?.trim();
  if (explicit) {
    const resolved = path.resolve(process.cwd(), explicit);
    if (!fs.existsSync(resolved)) {
      throw new Error("EMAIL_TEST_REAL_PDF_PATH_NOT_FOUND");
    }
    return resolved;
  }

  const query = `
    select file_path
    from (
      select ce."filePath" as file_path
      from "ConsultationEvidence" ce
      join "Consultation" c on c.id = ce."consultationId"
      join "Provider" p on p.id = c."providerId"
      where ce."evidenceType" = 'PDF_CAPTURED'
        and c.status in ('SUCCESS', 'PARTIAL_SUCCESS')
        and p.code = 'goiania'
      order by ce."createdAt" desc
      limit 1
    ) t;
  `;
  const result = spawnSync(
    "docker",
    ["exec", "-i", "fiscal-postgres", "psql", "-U", "fiscal_user", "-d", "fiscal_gateway", "-t", "-A"],
    {
      input: `${query.trim()}\n`,
      encoding: "utf8"
    }
  );

  if (result.status !== 0) {
    throw new Error(result.stderr.trim() || "REAL_PDF_QUERY_FAILED");
  }

  const found = result.stdout.trim();
  if (!found) {
    throw new Error("REAL_PDF_NOT_FOUND");
  }

  const localPath = found.replace(/^\/app\//, "");
  const resolved = path.resolve(process.cwd(), localPath);
  if (fs.existsSync(resolved)) {
    return resolved;
  }

  const fallbackCandidates = [
    path.resolve(process.cwd(), "storage", "taxas-goiania"),
    path.resolve(process.cwd(), "storage", "evidences", "goiania")
  ];
  for (const basePath of fallbackCandidates) {
    if (!fs.existsSync(basePath)) {
      continue;
    }

    const matches = walkPdfFiles(basePath);
    if (matches.length) {
      return matches.sort((left, right) => right.mtimeMs - left.mtimeMs)[0].filePath;
    }
  }

  throw new Error("REAL_PDF_PATH_NOT_ACCESSIBLE_FROM_HOST");
}

function walkPdfFiles(rootPath: string): Array<{ filePath: string; mtimeMs: number }> {
  const results: Array<{ filePath: string; mtimeMs: number }> = [];
  const stack = [rootPath];

  while (stack.length) {
    const current = stack.pop();
    if (!current) {
      continue;
    }

    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
        continue;
      }
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".pdf")) {
        continue;
      }
      const stat = fs.statSync(fullPath);
      results.push({ filePath: fullPath, mtimeMs: stat.mtimeMs });
    }
  }

  return results;
}

function buildPayload(mode: "minimal" | "real", pdfPath: string) {
  const isReal = mode === "real";
  return {
    providerCode: "goiania",
    municipalityName: "Goiania",
    taxpayerName: isReal ? "Cliente Guia Real" : "Cliente PDF Minimo",
    documentMasked: "54.***.***/****-87",
    consultationId: isReal ? "real-pdf-test" : "minimal-pdf-test",
    generatedAt: new Date().toISOString(),
    debts: [
      {
        providerCode: "goiania",
        municipalityName: "Goiania",
        taxpayerName: isReal ? "Cliente Guia Real" : "Cliente PDF Minimo",
        documentMasked: "54.***.***/****-87",
        registration: "7076622",
        debtType: "Taxa municipal",
        year: 2026,
        reference: "7076622",
        installment: 1,
        dueDate: "15/06/2026",
        amount: isReal ? 305.42 : 1,
        municipalIdentifier: "7076622"
      }
    ],
    totalAmount: isReal ? 305.42 : 1,
    attachments: [
      {
        filename: isReal ? safeFileLabel(pdfPath) : "pdf-minimo-teste.pdf",
        path: pdfPath,
        contentType: "application/pdf",
        providerCode: "goiania",
        source: "existing-guide" as const
      }
    ],
    attachmentDeliveryMode: "attachment",
    attachmentDeliveryValidated: true
  };
}

function createMinimalPdfFixture() {
  const targetDir = path.resolve(process.cwd(), "storage", "smokes", "email", "fixtures");
  fs.mkdirSync(targetDir, { recursive: true });
  const target = path.join(targetDir, "pdf-minimo-teste.pdf");
  if (!fs.existsSync(target)) {
    fs.copyFileSync(path.resolve(process.cwd(), "tests", "fixtures", "email", "valid-tax-guide.pdf"), target);
  }
  return target;
}

function sanitizeStatusResponse(rawResponse: unknown) {
  const root = (rawResponse && typeof rawResponse === "object" ? rawResponse : {}) as JsonRecord;
  const data = (root.data && typeof root.data === "object" ? root.data : {}) as JsonRecord;
  const attributes = (data.attributes && typeof data.attributes === "object" ? data.attributes : {}) as JsonRecord;
  const headers = (attributes.headers && typeof attributes.headers === "object" ? attributes.headers : {}) as JsonRecord;
  return {
    status: typeof attributes.status === "string" ? attributes.status : null,
    subject: typeof attributes.subject === "string" ? attributes.subject : null,
    from: typeof attributes.from === "string" ? maskEmail(attributes.from) : null,
    to: Array.isArray(attributes.to) ? attributes.to.map((entry) => maskEmail(String(entry))) : [],
    headers: {
      "Content-Type": headers["Content-Type"] ?? headers["content-type"] ?? null,
      "MIME-Version": headers["MIME-Version"] ?? headers["mime-version"] ?? null,
      "x-email-mode": headers["x-email-mode"] ?? null,
      "x-fiscal-test-kind": headers["x-fiscal-test-kind"] ?? null
    }
  };
}

async function main() {
  loadEnvFile();
  requireSafeTestMode();

  const modeArg = (process.argv[2] ?? "real").trim().toLowerCase();
  if (!["simple", "minimal", "real"].includes(modeArg)) {
    throw new Error("USE_MODE_simple_minimal_real");
  }
  const mode = modeArg as "simple" | "minimal" | "real";
  const now = new Date().toISOString().replaceAll(":", "-");
  const client = new LocawebSmtpClient();

  let subject = "";
  let bodyText = "";
  let bodyHtml = "";
  let attachmentPath: string | null = null;

  if (mode === "simple") {
    subject = `TESTE TAXAS - SIMPLES BACKEND FIXO - ${now}`;
    bodyText = "teste simples";
    bodyHtml = "<p>teste simples</p>";
  } else {
    attachmentPath = mode === "minimal" ? createMinimalPdfFixture() : resolveRealPdfPath();
    const service = new EmailTemplateService({} as never);
    const payload = buildPayload(mode, attachmentPath);
    const rendered = service.renderBackendDefaultOperationTemplateFromPayload({
      templateKey: "municipal_debts_found",
      payload,
      testModeEnabled: true
    });
    subject = rendered.subject;
    bodyText = rendered.bodyText;
    bodyHtml = rendered.bodyHtml ?? "";
  }

  const formatted = await buildLocawebBody({
    bodyText,
    bodyHtml,
    attachments: attachmentPath
      ? [
          {
            fileName: safeFileLabel(attachmentPath),
            filePath: attachmentPath,
            mimeType: "application/pdf"
          }
        ]
      : []
  });

  const sendResponse = await client.sendMessage({
    from: process.env.EMAIL_FROM_ADDRESS!.trim(),
    to: process.env.EMAIL_TEST_RECIPIENT!.trim(),
    subject,
    body: formatted.body,
    headers: {
      ...formatted.headers,
      "x-email-mode": "real-gated",
      "x-fiscal-test-kind": `backend-fixed-${mode}`
    }
  });

  const statusResponse = sendResponse.providerMessageId
    ? await client.getMessageStatus(sendResponse.providerMessageId)
    : null;

  const summary = {
    mode,
    subject,
    fromMasked: maskEmail(process.env.EMAIL_FROM_ADDRESS!.trim()),
    recipientEffectiveMasked: maskEmail(process.env.EMAIL_TEST_RECIPIENT!.trim()),
    filename: attachmentPath ? safeFileLabel(attachmentPath) : null,
    sizeBytes: attachmentPath ? fs.statSync(attachmentPath).size : 0,
    sha256: attachmentPath ? sha256File(attachmentPath) : null,
    contentType: formatted.headers["Content-Type"] ?? "text/plain; charset=utf-8",
    hasMultipart: /multipart\//i.test(formatted.headers["Content-Type"] ?? ""),
    hasAttachmentDisposition: /Content-Disposition:\s*attachment/i.test(formatted.body),
    providerMessageId: sendResponse.providerMessageId ?? null,
    providerHttpStatus: sendResponse.httpStatus,
    rawStatus: statusResponse?.status ?? null,
    providerDeliveryStage: mapProviderDeliveryStage(statusResponse?.status),
    safeStatusDetails: sanitizeStatusResponse(statusResponse?.rawResponse ?? null)
  };

  console.log(JSON.stringify(summary, null, 2));
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
