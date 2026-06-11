const fs = require("node:fs/promises");
const { readFileSync, existsSync } = require("node:fs");
const path = require("node:path");

loadEnvFile(path.join(process.cwd(), ".env"));

const baseUrl = process.env.LOCAWEB_SMTP_API_BASE_URL ?? "https://api.smtplw.com.br";
const timeoutMs = Number(process.env.LOCAWEB_SMTP_TIMEOUT_MS ?? 30000);
const scope = "sistemaconsultataxas";

async function main() {
  const currentToken = sanitizeToken(process.env.LOCAWEB_SMTP_TOKEN);
  if (!currentToken) {
    throw new Error("ENV_INVALID_LOCAWEB_SMTP_TOKEN");
  }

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

  const response = await fetchWithTimeout(`${baseUrl}/v1/settings/smtp_tokens`, {
    method: "POST",
    headers: {
      "x-auth-token": currentToken,
      "content-type": "application/json",
      accept: "application/json"
    },
    body: JSON.stringify({ scope })
  });

  const rawBody = await safeParseBody(response);
  const nextToken = extractToken(rawBody);

  if (!response.ok) {
    await writeJson(path.join(artifactDir, "token-refresh-response.json"), {
      httpStatus: response.status,
      statusText: response.statusText,
      body: maskDeep(rawBody)
    });
    throw new Error(`LOCAWEB_TOKEN_REFRESH_FAILED_${response.status}`);
  }

  if (!nextToken) {
    await writeJson(path.join(artifactDir, "token-refresh-response.json"), {
      httpStatus: response.status,
      statusText: response.statusText,
      body: maskDeep(rawBody)
    });
    throw new Error("LOCAWEB_TOKEN_REFRESH_TOKEN_MISSING");
  }

  await updateEnvToken(path.join(process.cwd(), ".env"), nextToken);

  const metadata = {
    generatedAt: now.toISOString(),
    baseUrl,
    scope,
    tokenUpdatedInEnv: true,
    previousTokenPresent: true,
    newTokenLength: nextToken.length,
    requestHeaders: {
      "x-auth-token": "<masked>",
      "content-type": "application/json",
      accept: "application/json"
    }
  };

  const summary = {
    httpStatus: response.status,
    scope,
    tokenGenerated: true,
    tokenUpdatedInEnv: true,
    artifactDir
  };

  await writeJson(path.join(artifactDir, "metadata.json"), metadata);
  await writeJson(path.join(artifactDir, "token-refresh-response.json"), {
    httpStatus: response.status,
    statusText: response.statusText,
    body: maskDeep(rawBody)
  });
  await writeJson(path.join(artifactDir, "token-refresh-summary.json"), summary);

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

function sanitizeToken(token) {
  const trimmed = token?.trim();
  if (!trimmed) {
    return "";
  }

  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1).trim();
  }

  return trimmed;
}

async function fetchWithTimeout(url, init) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal
    });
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

function extractToken(payload) {
  if (!payload || typeof payload !== "object") {
    return null;
  }

  const candidates = [];
  collectTokenCandidates(payload, candidates);
  return candidates.find((value) => typeof value === "string" && value.trim()) ?? null;
}

function collectTokenCandidates(value, output) {
  if (!value || typeof value !== "object") {
    return;
  }

  for (const [key, entry] of Object.entries(value)) {
    const lower = key.toLowerCase();
    if (typeof entry === "string" && lower.includes("token")) {
      output.push(entry.trim());
    }

    if (entry && typeof entry === "object") {
      collectTokenCandidates(entry, output);
    }
  }
}

async function updateEnvToken(envPath, token) {
  const content = await fs.readFile(envPath, "utf8");
  const lines = content.split(/\r?\n/u);
  let replaced = false;
  const nextLines = lines.map((line) => {
    if (line.startsWith("LOCAWEB_SMTP_TOKEN=")) {
      replaced = true;
      return `LOCAWEB_SMTP_TOKEN=${token}`;
    }
    return line;
  });

  if (!replaced) {
    nextLines.push(`LOCAWEB_SMTP_TOKEN=${token}`);
  }

  await fs.writeFile(envPath, nextLines.join("\n"));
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
