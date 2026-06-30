const fs = require("node:fs/promises");
const { readFileSync, existsSync } = require("node:fs");
const path = require("node:path");

loadEnvFile(path.join(process.cwd(), ".env"));

const { LocawebSmtpClient } = require("../apps/fiscal-gateway-api/dist/modules/email/locaweb-smtp.client.js");
const { EmailTemplateService } = require("../apps/fiscal-gateway-api/dist/modules/email/email-template.service.js");
const { buildLocawebBody } = require("../apps/fiscal-gateway-api/dist/modules/email/locaweb-mime-message.util.js");
const { validatePdfFile } = require("../apps/fiscal-gateway-api/dist/modules/email/email-pdf.util.js");

async function main() {
  validateEnv();

  const artifactDir = await createArtifactDir();
  const pdf = await resolvePdf();
  const payload = buildTaxPayload(pdf);
  const rendered = new EmailTemplateService({}).renderMunicipalDebtsFoundFromPayload({
    templateKey: "municipal_debts_found",
    payload,
    testModeEnabled: true
  });
  const formatted = await buildLocawebBody({
    bodyText: rendered.bodyText,
    bodyHtml: rendered.bodyHtml ?? null,
    attachments: [
      {
        fileName: payload.attachments[0].filename,
        filePath: payload.attachments[0].path,
        mimeType: payload.attachments[0].contentType
      }
    ]
  });

  const client = new LocawebSmtpClient();
  const smtpResponse = await client.sendMessage({
    from: process.env.EMAIL_FROM_ADDRESS,
    to: process.env.EMAIL_TEST_RECIPIENT,
    subject: rendered.subject,
    body: formatted.body,
    headers: {
      ...formatted.headers,
      "x-email-mode": "real-attachment-smoke"
    }
  });

  const statusResponse = smtpResponse.providerMessageId
    ? await client.getMessageStatus(smtpResponse.providerMessageId)
    : null;

  const dispatchResult = {
    status: smtpResponse.accepted ? "ACCEPTED" : "FAILED",
    providerName: "locaweb-rest-api",
    format: "mime-multipart-in-body",
    effectiveRecipients: [process.env.EMAIL_TEST_RECIPIENT],
    attachmentsCount: payload.attachments.length,
    providerMessageId: smtpResponse.providerMessageId ?? null,
    providerMessageIdNotAvailableButAccepted: smtpResponse.accepted && !smtpResponse.providerMessageId,
    accepted: smtpResponse.accepted,
    rejected: !smtpResponse.accepted,
    httpStatus: smtpResponse.httpStatus
  };

  await writeJson(path.join(artifactDir, "metadata.json"), {
    generatedAt: new Date().toISOString(),
    provider: "locaweb-rest-api",
    externalSend: true,
    deliveryMode: process.env.EMAIL_DELIVERY_MODE,
    testMode: process.env.EMAIL_TEST_MODE,
    effectiveRecipient: process.env.EMAIL_TEST_RECIPIENT,
    pdfUsed: pdf.path,
    pdfSource: pdf.source
  });
  await writeJson(path.join(artifactDir, "email-payload.json"), payload);
  await writeJson(path.join(artifactDir, "attachments-validation.json"), [pdf.validation]);
  await fs.writeFile(path.join(artifactDir, "rendered-email.html"), rendered.bodyHtml ?? "", "utf8");
  await fs.writeFile(path.join(artifactDir, "rendered-email.txt"), rendered.bodyText, "utf8");
  await writeJson(path.join(artifactDir, "dispatch-result.json"), dispatchResult);
  await writeJson(path.join(artifactDir, "smtp-response.json"), {
    send: sanitizeSmtpResponse(smtpResponse),
    status: sanitizeSmtpResponse(statusResponse)
  });

  process.stdout.write(`${JSON.stringify({
    Status: dispatchResult.status,
    "Provider de envio": "locaweb-rest-api",
    "Formato usado": "mime-multipart-in-body",
    "Destinatario efetivo": process.env.EMAIL_TEST_RECIPIENT,
    "PDF usado": pdf.path,
    "PDF header": pdf.header,
    "Attachment filename": payload.attachments[0].filename,
    "Attachments count": payload.attachments.length,
    ProviderMessageId: dispatchResult.providerMessageId,
    Accepted: dispatchResult.accepted,
    Rejected: dispatchResult.rejected,
    "SMTP/API status": smtpResponse.httpStatus,
    Artefatos: artifactDir
  }, null, 2)}\n`);
}

function validateEnv() {
  if ((process.env.EMAIL_SMTP_ATTACHMENT_SMOKE_ENABLED ?? "").trim().toLowerCase() !== "true") {
    throw new Error("SMTP_CONFIG_MISSING");
  }
  if ((process.env.EMAIL_TEST_MODE ?? "").trim().toLowerCase() !== "true") {
    throw new Error("DRY_RUN_NOT_ALLOWED_FOR_THIS_SMOKE");
  }
  if (!process.env.EMAIL_TEST_RECIPIENT?.trim()) {
    throw new Error("SMTP_CONFIG_MISSING");
  }
  if ((process.env.EMAIL_DELIVERY_MODE ?? "").trim().toLowerCase() !== "real") {
    throw new Error("DRY_RUN_NOT_ALLOWED_FOR_THIS_SMOKE");
  }
  if ((process.env.EMAIL_REAL_SEND_ENABLED ?? "").trim().toLowerCase() !== "true") {
    throw new Error("SMTP_CONFIG_MISSING");
  }
  if (!process.env.LOCAWEB_SMTP_TOKEN?.trim()) {
    throw new Error("SMTP_CONFIG_MISSING");
  }
  if (!process.env.EMAIL_FROM_ADDRESS?.trim()) {
    throw new Error("SMTP_CONFIG_MISSING");
  }
}

async function resolvePdf() {
  const preferred = path.resolve(process.cwd(), "storage", "guides", "aparecida", "2026-06-03", "54.xxx.xxx_xxxx-87", "45282371", "duam.pdf");
  const fallback = path.resolve(process.cwd(), "tests", "fixtures", "email", "valid-tax-guide.pdf");
  const selected = existsSync(preferred) ? preferred : fallback;
  const source = existsSync(preferred) ? "real-storage-guide" : "safe-fixture";
  const validation = validatePdfFile(selected);
  if (!existsSync(selected)) {
    throw new Error("PDF_NOT_FOUND");
  }
  if (!validation.valid) {
    throw new Error("PDF_INVALID");
  }
  const buffer = await fs.readFile(selected);
  return {
    path: selected,
    source,
    header: buffer.subarray(0, 4).toString("utf8"),
    validation: {
      providerCode: "aparecida",
      source,
      path: selected,
      filename: path.basename(selected),
      valid: validation.valid,
      reason: validation.reason,
      sizeBytes: validation.sizeBytes
    }
  };
}

function buildTaxPayload(pdf) {
  return {
    providerCode: "aparecida",
    municipalityName: "Aparecida de Goiania",
    taxpayerName: "Contribuinte teste operacional",
    documentMasked: "54.***.***/****-87",
    consultationId: "smtp-attachment-smoke",
    generatedAt: new Date().toISOString(),
    debts: [
      {
        providerCode: "aparecida",
        municipalityName: "Aparecida de Goiania",
        taxpayerName: "Contribuinte teste operacional",
        documentMasked: "54.***.***/****-87",
        registration: "45282371",
        debtType: "Taxa municipal",
        year: 2026,
        reference: "45282371",
        installment: 0,
        dueDate: "03/06/2026",
        amount: 1,
        municipalIdentifier: "45282371"
      }
    ],
    totalAmount: 1,
    attachments: [
      {
        filename: "taxa-municipal-aparecida.pdf",
        path: pdf.path,
        contentType: "application/pdf",
        providerCode: "aparecida",
        source: pdf.source === "real-storage-guide" ? "existing-guide" : "generated-guide"
      }
    ]
  };
}

function sanitizeSmtpResponse(value) {
  if (!value) {
    return null;
  }
  return JSON.parse(JSON.stringify(value, (_key, entry) => {
    if (typeof entry === "string") {
      return entry
        .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/giu, (email) => {
          const [localPart, domain] = email.split("@");
          return `${localPart.slice(0, 2)}***@${domain}`;
        })
        .replace(/\b\d{14}\b/gu, (document) => `${document.slice(0, 2)}**********${document.slice(-2)}`);
    }
    return entry;
  }));
}

async function createArtifactDir() {
  const now = new Date();
  const target = path.join(
    process.cwd(),
    "storage",
    "smokes",
    "email-smtp-attachment",
    now.toISOString().slice(0, 10),
    now.toISOString().slice(11, 19).replaceAll(":", "")
  );
  await fs.mkdir(target, { recursive: true });
  return target;
}

async function writeJson(target, value) {
  await fs.writeFile(target, JSON.stringify(value, null, 2), "utf8");
}

function loadEnvFile(filePath) {
  if (!existsSync(filePath)) {
    return;
  }

  const content = readFileSync(filePath, "utf8");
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

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`${message}\n`);
  process.exit(1);
});
