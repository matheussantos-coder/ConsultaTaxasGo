const fs = require("node:fs/promises");
const { readFileSync, existsSync } = require("node:fs");
const path = require("node:path");

loadEnvFile(path.join(process.cwd(), ".env"));

const baseUrl = process.env.LOCAWEB_SMTP_API_BASE_URL ?? "https://api.smtplw.com.br";
const timeoutMs = Number(process.env.LOCAWEB_SMTP_TIMEOUT_MS ?? 30000);
const previousPostStatus = 401;
const validMessagesQuery = "/v1/messages?status=all&start_date=2026-06-01&end_date=2026-06-03&per=1";
const manualCommands = [
  '$headers = @{',
  '  "x-auth-token" = $env:LOCAWEB_SMTP_TOKEN',
  '  "Content-Type" = "application/json"',
  '  "Accept" = "application/json"',
  '}',
  "",
  'Invoke-RestMethod `',
  '  -Uri "https://api.smtplw.com.br/v1/messages?status=all&start_date=2026-06-01&end_date=2026-06-03&per=1" `',
  '  -Headers $headers `',
  '  -Method GET',
  "",
  'Invoke-RestMethod `',
  '  -Uri "https://api.smtplw.com.br/v1/settings/domains" `',
  '  -Headers $headers `',
  '  -Method GET',
  "",
  'Invoke-RestMethod `',
  '  -Uri "https://api.smtplw.com.br/v1/settings/smtp_tokens" `',
  '  -Headers $headers `',
  '  -Method GET'
];

async function main() {
  const tokenInfo = getSanitizedTokenInfo(process.env.LOCAWEB_SMTP_TOKEN);
  validateEnv(tokenInfo);

  const now = new Date();
  const artifactDir = path.join(
    process.cwd(),
    "storage",
    "smokes",
    "email",
    "locaweb-auth",
    now.toISOString().slice(0, 10),
    now.toISOString().slice(11, 19).replaceAll(":", "")
  );

  await fs.mkdir(artifactDir, { recursive: true });

  const requestHeaders = {
    "x-auth-token": tokenInfo.sanitizedToken,
    "content-type": "application/json",
    accept: "application/json"
  };

  const checks = [
    { fileName: "messages-list-response.json", endpoint: validMessagesQuery, method: "GET" },
    { fileName: "domains-response.json", endpoint: "/v1/settings/domains", method: "GET" },
    { fileName: "smtp-tokens-response.json", endpoint: "/v1/settings/smtp_tokens", method: "GET" }
  ];

  const results = [];
  for (const check of checks) {
    results.push(await runCheck(check, requestHeaders));
  }

  const summary = buildSummary(results, tokenInfo, artifactDir);
  const metadata = {
    generatedAt: now.toISOString(),
    baseUrl,
    env: {
      LOCAWEB_SMTP_API_BASE_URL: baseUrl,
      LOCAWEB_SMTP_TIMEOUT_MS: String(timeoutMs),
      EMAIL_TEST_MODE: process.env.EMAIL_TEST_MODE,
      EMAIL_TEST_RECIPIENT: process.env.EMAIL_TEST_RECIPIENT,
      EMAIL_FROM_ADDRESS: process.env.EMAIL_FROM_ADDRESS ? maskEmail(process.env.EMAIL_FROM_ADDRESS) : "<missing>",
      LOCAWEB_SMTP_TOKEN: "<masked>"
    },
    token: {
      present: tokenInfo.present,
      sanitized: tokenInfo.changed,
      quotedInputDetected: tokenInfo.quotedInputDetected,
      leadingOrTrailingWhitespaceRemoved: tokenInfo.whitespaceTrimmed,
      length: tokenInfo.length
    },
    requestHeaders: maskHeaders(requestHeaders),
    manualCommands
  };

  await writeJson(path.join(artifactDir, "metadata.json"), metadata);
  for (const result of results) {
    await writeJson(path.join(artifactDir, result.fileName), result);
  }
  await writeJson(path.join(artifactDir, "auth-summary.json"), summary);

  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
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

    process.env[key] = trimmed.slice(separatorIndex + 1);
  }
}

function validateEnv(tokenInfo) {
  if (!tokenInfo.present) {
    throw new Error("ENV_INVALID_LOCAWEB_SMTP_TOKEN");
  }

  if ((process.env.EMAIL_TEST_MODE ?? "").trim().toLowerCase() !== "true") {
    throw new Error("ENV_INVALID_EMAIL_TEST_MODE");
  }
}

function getSanitizedTokenInfo(rawToken) {
  const original = rawToken ?? "";
  const trimmed = original.trim();
  let sanitized = trimmed;
  let quotedInputDetected = false;

  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    sanitized = trimmed.slice(1, -1).trim();
    quotedInputDetected = true;
  }

  return {
    present: Boolean(sanitized),
    sanitizedToken: sanitized,
    changed: sanitized !== original,
    whitespaceTrimmed: trimmed !== original,
    quotedInputDetected,
    length: sanitized.length
  };
}

async function runCheck(check, headers) {
  const url = `${baseUrl}${check.endpoint}`;
  const response = await fetchWithTimeout(url, {
    method: check.method,
    headers
  });
  const rawBody = await safeParseBody(response);
  const headerEntries = Object.fromEntries(response.headers.entries());

  return {
    endpoint: check.endpoint,
    method: check.method,
    url,
    fileName: check.fileName,
    ok: response.ok,
    httpStatus: response.status,
    statusText: response.statusText,
    request: {
      method: check.method,
      headers: maskHeaders(headers)
    },
    response: {
      headers: maskHeaders(headerEntries),
      body: maskDeep(rawBody)
    }
  };
}

async function fetchWithTimeout(url, init) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal
    });
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new Error("LOCAWEB_AUTH_TIMEOUT");
    }

    throw new Error(`LOCAWEB_AUTH_UNAVAILABLE: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    clearTimeout(timeout);
  }
}

async function safeParseBody(response) {
  const text = await response.text();
  if (!text) {
    return null;
  }

  try {
    return JSON.parse(text);
  } catch {
    return { bodyPreview: text.slice(0, 500) };
  }
}

function buildSummary(results, tokenInfo, artifactDir) {
  const messages = results.find((entry) => entry.endpoint === validMessagesQuery);
  const domains = results.find((entry) => entry.endpoint === "/v1/settings/domains");
  const smtpTokens = results.find((entry) => entry.endpoint === "/v1/settings/smtp_tokens");
  const statuses = results.map((entry) => entry.httpStatus);
  const all401 = statuses.length > 0 && statuses.every((status) => status === 401);

  return {
    tokenPresent: tokenInfo.present,
    tokenSanitized: tokenInfo.changed,
    headerUsed: {
      "x-auth-token": "<masked>",
      "Content-Type": "application/json",
      Accept: "application/json"
    },
    messagesQuery: validMessagesQuery,
    getMessagesStatus: messages?.httpStatus ?? null,
    getDomainsStatus: domains?.httpStatus ?? null,
    getSmtpTokensStatus: smtpTokens?.httpStatus ?? null,
    postMessagesStatus: previousPostStatus,
    allEndpointsUnauthorized: all401 && previousPostStatus === 401,
    diagnostic: all401
      ? "Token rejeitado em todos os endpoints. Indica token invalido, token de produto errado, conta errada ou token SMTP API nao pertencente ao ambiente api.smtplw.com.br."
      : "Autenticacao nao falhou uniformemente em todos os endpoints. Verificar diferenca de permissao entre leitura e envio.",
    validateTokenInLocawebPanel: all401,
    validateSenderNow: !all401 && previousPostStatus === 403,
    artifactDir,
    manualCommands
  };
}

function maskHeaders(headers) {
  const output = {};
  for (const [key, value] of Object.entries(headers ?? {})) {
    const lower = key.toLowerCase();
    if (lower === "x-auth-token" || lower === "authorization") {
      output[key] = "<masked>";
      continue;
    }

    output[key] = maskDeep(value);
  }
  return output;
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
      const lower = key.toLowerCase();
      if (lower.includes("token") || lower === "authorization") {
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
  return maskEmail(value);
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

async function writeJson(filePath, payload) {
  await fs.writeFile(filePath, JSON.stringify(payload, null, 2));
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
