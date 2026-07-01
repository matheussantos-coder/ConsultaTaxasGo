const { spawnSync } = require("node:child_process");
const assert = require("node:assert/strict");

if (typeof process.loadEnvFile === "function") {
  try {
    process.loadEnvFile();
  } catch (error) {
    if (error?.code !== "ENOENT") {
      throw error;
    }
  }
}

const API_BASE_URL = process.env.API_BASE_URL ?? "http://localhost:3001";
const DEMO_PRINCIPAL = {
  sub: "fase02-test-user",
  email: "fase02-tests@example.com",
  tenantId: "11111111-1111-1111-1111-111111111111",
  workspaceId: "22222222-2222-2222-2222-222222222222",
  roles: ["ADMIN"]
};

async function fetchJson(path, options = {}) {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...options,
    headers: {
      "content-type": "application/json",
      ...(options.headers ?? {})
    }
  });

  const text = await response.text();
  const payload = text ? JSON.parse(text) : null;

  if (!response.ok) {
    const error = new Error(`Request failed with status ${response.status}`);
    error.status = response.status;
    error.payload = payload;
    throw error;
  }

  return payload;
}

async function fetchText(path, options = {}) {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...options,
    headers: {
      ...(options.headers ?? {})
    }
  });

  const text = await response.text();

  if (!response.ok) {
    const error = new Error(`Request failed with status ${response.status}`);
    error.status = response.status;
    error.payload = text;
    throw error;
  }

  return text;
}

async function createDemoToken() {
  let response;

  try {
    response = await fetchJson("/api/v1/auth/token", {
      method: "POST",
      body: JSON.stringify(DEMO_PRINCIPAL)
    });
  } catch (error) {
    if (error?.status !== 401) {
      throw error;
    }

    const username = process.env.ADMIN_AUTH_USERNAME;
    const password = process.env.ADMIN_AUTH_PASSWORD;
    assert.ok(username && password, "Admin credentials are required when demo auth is disabled");
    response = await fetchJson("/api/v1/auth/login", {
      method: "POST",
      body: JSON.stringify({ username, password })
    });
  }

  assert.ok(response.accessToken, "Expected demo token to be returned");
  return response.accessToken;
}

async function createConsultation({
  providerCode = "goiania",
  municipalRegistration,
  metadata = {},
  correlationId
}) {
  const token = await createDemoToken();
  const payload = await fetchJson("/api/v1/consultations", {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "x-correlation-id": correlationId ?? `corr-test-${municipalRegistration}`
    },
    body: JSON.stringify({
      providerCode,
      municipalRegistration,
      metadata
    })
  });

  return {
    token,
    consultation: payload
  };
}

async function getConsultation(id, token) {
  return fetchJson(`/api/v1/consultations/${id}`, {
    headers: {
      authorization: `Bearer ${token}`
    }
  });
}

async function getPayloads(id, token) {
  return fetchJson(`/api/v1/consultations/${id}/payloads`, {
    headers: {
      authorization: `Bearer ${token}`
    }
  });
}

async function getEvidences(id, token) {
  return fetchJson(`/api/v1/consultations/${id}/evidences`, {
    headers: {
      authorization: `Bearer ${token}`
    }
  });
}

async function getMetrics() {
  return fetchText("/metrics");
}

async function collectSseEvents(id, token, {
  maxEvents = 32,
  timeoutMs = 15000,
  predicate
} = {}) {
  const controller = new AbortController();
  const response = await fetch(`${API_BASE_URL}/api/v1/consultations/${id}/stream`, {
    headers: {
      authorization: `Bearer ${token}`
    },
    signal: controller.signal
  });

  if (!response.ok || !response.body) {
    throw new Error(`Could not open SSE stream for consultation ${id}`);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const events = [];
  let buffer = "";
  const startedAt = Date.now();

  while (Date.now() - startedAt < timeoutMs) {
    const { done, value } = await reader.read();

    if (done) {
      break;
    }

    buffer += decoder.decode(value, { stream: true });
    const chunks = buffer.split("\n\n");
    buffer = chunks.pop() ?? "";

    for (const chunk of chunks) {
      const parsed = parseSseChunk(chunk);
      if (!parsed || parsed.event === "heartbeat") {
        continue;
      }

      events.push(parsed);

      if ((predicate && predicate(events)) || events.length >= maxEvents) {
        controller.abort();
        return events;
      }
    }
  }

  controller.abort();
  return events;
}

async function waitForConsultation(id, token, predicate, timeoutMs = 20000) {
  const startedAt = Date.now();

  while (Date.now() - startedAt < timeoutMs) {
    const consultation = await getConsultation(id, token);
    if (predicate(consultation)) {
      return consultation;
    }

    await sleep(1000);
  }

  throw new Error(`Consultation ${id} did not reach expected state within ${timeoutMs}ms`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function dockerExecNode(script) {
  const result = spawnSync("docker", ["exec", "fiscal-gateway-api", "node", "-e", script], {
    encoding: "utf8"
  });

  if (result.status !== 0) {
    throw new Error(result.stderr || result.stdout || "docker exec failed");
  }

  return result.stdout.trim();
}

function uniqueRegistration(prefix) {
  return `${prefix}-${Date.now()}`;
}

function parseSseChunk(chunk) {
  const eventLine = chunk.split("\n").find((line) => line.startsWith("event:"));
  const dataLine = chunk.split("\n").find((line) => line.startsWith("data:"));

  if (!eventLine || !dataLine) {
    return null;
  }

  return {
    event: eventLine.replace("event:", "").trim(),
    ...JSON.parse(dataLine.replace("data:", "").trim())
  };
}

module.exports = {
  createConsultation,
  createDemoToken,
  collectSseEvents,
  dockerExecNode,
  fetchJson,
  fetchText,
  getConsultation,
  getMetrics,
  getEvidences,
  getPayloads,
  sleep,
  uniqueRegistration,
  waitForConsultation
};
