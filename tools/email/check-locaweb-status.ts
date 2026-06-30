import fs from "node:fs";
import path from "node:path";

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

function maskEmailArray(value: unknown) {
  return Array.isArray(value) ? value.map((entry) => maskEmail(String(entry))) : [];
}

function asRecord(value: unknown): JsonRecord {
  return value && typeof value === "object" && !Array.isArray(value) ? value as JsonRecord : {};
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

function sanitizeStatusResponse(rawResponse: unknown) {
  const root = asRecord(rawResponse);
  const data = asRecord(root.data);
  const attributes = asRecord(data.attributes);
  const headers = asRecord(attributes.headers);
  const body = typeof attributes.body === "string" ? attributes.body : "";

  return {
    links: asRecord(root.links),
    from: typeof attributes.from === "string" ? maskEmail(attributes.from) : null,
    to: maskEmailArray(attributes.to),
    cc: maskEmailArray(attributes.cc),
    bcc: maskEmailArray(attributes.bcc),
    subject: typeof attributes.subject === "string" ? attributes.subject : null,
    status: typeof attributes.status === "string" ? attributes.status : null,
    response: attributes.response ?? null,
    headers: {
      "Content-Type": headers["Content-Type"] ?? headers["content-type"] ?? null,
      "MIME-Version": headers["MIME-Version"] ?? headers["mime-version"] ?? null,
      "x-email-mode": headers["x-email-mode"] ?? null,
      "x-fiscal-test-kind": headers["x-fiscal-test-kind"] ?? null
    },
    bodySummary: {
      length: body.length,
      hasMultipartMixed: /multipart\/mixed/i.test(String(headers["Content-Type"] ?? headers["content-type"] ?? "")),
      hasAttachmentDisposition: /Content-Disposition:\s*attachment/i.test(body),
      containsBase64Payload: /Content-Transfer-Encoding:\s*base64/i.test(body)
    },
    bouncedRecipientsCount: Array.isArray(attributes.bounced_recipients) ? attributes.bounced_recipients.length : 0
  };
}

function extractRawStatus(rawResponse: unknown) {
  const root = asRecord(rawResponse);
  const direct = root.status;
  if (typeof direct === "string" && direct.trim()) {
    return direct;
  }

  const data = asRecord(root.data);
  const attributes = asRecord(data.attributes);
  const nested = attributes.status;
  return typeof nested === "string" && nested.trim() ? nested : null;
}

async function main() {
  loadEnvFile();

  const providerMessageId = process.argv[2]?.trim();
  if (!providerMessageId) {
    throw new Error("Uso: pnpm exec ts-node --project tools/email/tsconfig.json --transpile-only tools/email/check-locaweb-status.ts <providerMessageId>");
  }

  const token = process.env.LOCAWEB_SMTP_TOKEN?.trim();
  if (!token) {
    throw new Error("LOCAWEB_SMTP_TOKEN_NOT_CONFIGURED");
  }

  const response = await fetch(`https://api.smtplw.com.br/v1/messages/${encodeURIComponent(providerMessageId)}`, {
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      "x-auth-token": token
    }
  });

  const rawResponse = await response.json() as unknown;
  const rawStatus = extractRawStatus(rawResponse);

  console.log(JSON.stringify({
    providerMessageId,
    rawStatus,
    providerDeliveryStage: mapProviderDeliveryStage(rawStatus),
    updatedAt: new Date().toISOString(),
    safeDetails: sanitizeStatusResponse(rawResponse)
  }, null, 2));
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
