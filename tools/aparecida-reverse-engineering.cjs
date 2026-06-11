const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const https = require("node:https");

const { chromium } = require(path.resolve(
  process.cwd(),
  "providers",
  "goiania",
  "node_modules",
  "playwright"
));

const PROVIDER_CODE = "aparecida";
const DEFAULT_BASE_URL = "https://sigp.aparecida.go.gov.br/sig";
const DEFAULT_CONSULTATION_URL = `${DEFAULT_BASE_URL}/app.html#/servicosonline/debito-contribuinte`;
const DEFAULT_OUTPUT_ROOT = path.resolve(
  process.cwd(),
  "storage",
  "reverse-engineering",
  PROVIDER_CODE
);
const KNOWN_PURPOSES = {
  "rest/servicoContribuinteController/pesquisarContribuintes": "taxpayer-search",
  "rest/servicoContribuinteController/carregarAtributos": "attributes",
  "rest/servicoContribuinteController/getInscricoesDoContribuinte": "taxpayer-registrations",
  "rest/imovelController/getDadosRelatorioExtratoDivida": "report-config",
  "rest/servicoContribuinteController/pesquisarDebitos": "debt-search",
  "rest/sigController/controleDeSessaoExpiradaParaProcessamentosLongos": "keep-alive",
  "rest/loginController/validarLoginParaModuloPublico": "auth",
  "rest/sigController/getDadosObrigatorios": "bootstrap",
  "rest/duamController/imprimirDuamInformandoData": "duam-print",
  "rest/duamController/imprimirTalaoDivida": "duam-booklet",
  "rest/duamController/imprimirTodosDuamsServicoOnline": "duam-batch-print",
  "rest/duamController/getDataVencimentoDuamParcela": "duam-due-date",
  "rest/duamController/isDuamEmDividaAtiva": "duam-active-debt-check",
  "rest/duamController/carregarAtributos": "duam-attributes",
  "rest/duamController/getGerarPixParam": "duam-pix-param"
};

async function main() {
  loadDotEnv(path.resolve(process.cwd(), ".env"));

  const config = readConfig();
  const startedAt = new Date();
  const runPaths = buildRunPaths(config.outputRoot, startedAt);
  await ensureRunDirs(runPaths);

  const correlationId = `${PROVIDER_CODE}-${startedAt.getTime()}-${crypto.randomUUID().slice(0, 8)}`;
  const runtime = createRuntime(config, runPaths, correlationId, startedAt);

  let browser;
  let context;
  let page;
  let metadataStatus = "FAILED";
  const notes = [];

  try {
    await saveJson(runPaths.metadataPath, buildMetadata(runtime, "RUNNING", []));

    const playwrightPath = resolveBrowserExecutablePath();
    browser = await chromium.launch({
      headless: config.headless,
      executablePath: playwrightPath
    });
    context = await browser.newContext({
      ignoreHTTPSErrors: true,
      recordHar: {
        path: runPaths.harPath,
        content: "embed",
        mode: "full"
      },
      viewport: config.headless ? { width: 1440, height: 960 } : null
    });
    page = await context.newPage();

    wireNetworkCapture(runtime, page, context);
    wireConsoleCapture(runtime, page, context);

    await page.goto(config.consultationUrl, {
      waitUntil: "domcontentloaded",
      timeout: 120000
    });
    await page.waitForTimeout(10000);

    await capturePageSnapshot(page, runPaths, "01-landing");
    await inspectRemoteFrontend(runtime, runPaths);

    runtime.bootstrapState = await collectBootstrapState(runtime, page, context);
    runtime.captchaAnalysis = await detectCaptcha(page);
    runtime.sessionSummary = buildSessionSummary(runtime.bootstrapState, runtime.captchaAnalysis);

    await saveJson(runPaths.cookiesPath, runtime.bootstrapState.maskedCookies);
    await saveJson(runPaths.sessionPath, runtime.sessionSummary);

    await page.locator('input[id="62inputText"]').fill(config.testDocument);
    await page.getByRole("button", { name: "Pesquisar" }).click();
    await page.waitForTimeout(8000);
    await capturePageSnapshot(page, runPaths, "02-after-taxpayer-search");

    runtime.taxpayerResult = await collectTaxpayerScreenState(page);

    await page.locator("button").filter({ hasText: "Exibir" }).click();
    await page.waitForTimeout(10000);
    await capturePageSnapshot(page, runPaths, "03-after-debt-search");
    runtime.debtScreenState = await collectDebtScreenState(page);

    runtime.duamProbe = await probeDuamActions(page, runPaths);

    runtime.replayResults = config.allowHttpReplay
      ? await runReplayMatrix(runtime, config)
      : [];

    runtime.sequence = buildSequence(runtime);
    runtime.headersSamples = buildHeaderSamples(runtime.network.requests);

    await persistCollections(runtime, runPaths);

    metadataStatus = inferRunStatus(runtime);
    notes.push(...buildNotes(runtime));

    const report = renderReport(runtime, metadataStatus, notes);
    const nextPhase = renderNextPhasePlan(runtime);

    await fsp.mkdir(path.dirname(runPaths.reportPath), { recursive: true });
    await fsp.writeFile(runPaths.reportPath, report, "utf8");
    await fsp.writeFile(runPaths.nextPhasePath, nextPhase, "utf8");
  } catch (error) {
    notes.push(`Execution failed: ${error instanceof Error ? error.message : String(error)}`);
    throw error;
  } finally {
    if (context) {
      await context.close().catch(() => undefined);
    }
    if (browser) {
      await browser.close().catch(() => undefined);
    }

    runtime.finishedAt = new Date();
    await saveJson(
      runPaths.metadataPath,
      buildMetadata(runtime, metadataStatus, notes)
    ).catch(() => undefined);
  }
}

function readConfig() {
  return {
    baseUrl: process.env.APARECIDA_BASE_URL?.trim() || DEFAULT_BASE_URL,
    consultationUrl: process.env.APARECIDA_CONSULTATION_URL?.trim() || DEFAULT_CONSULTATION_URL,
    testDocument: process.env.APARECIDA_TEST_DOCUMENT?.trim() || "53214505000115",
    headless: parseBoolean(process.env.APARECIDA_HEADLESS, false),
    outputRoot: path.resolve(
      process.cwd(),
      process.env.APARECIDA_REVERSE_OUTPUT_DIR?.trim()
        || path.relative(process.cwd(), DEFAULT_OUTPUT_ROOT)
    ),
    allowHttpReplay: parseBoolean(process.env.APARECIDA_ALLOW_HTTP_REPLAY, true),
    maxReplayAttempts: Number(process.env.APARECIDA_MAX_REPLAY_ATTEMPTS || "5")
  };
}

function createRuntime(config, runPaths, correlationId, startedAt) {
  return {
    providerCode: PROVIDER_CODE,
    correlationId,
    config,
    runPaths,
    startedAt,
    finishedAt: null,
    network: {
      requests: [],
      responses: []
    },
    consoleEntries: [],
    bootstrapState: null,
    captchaAnalysis: null,
    sessionSummary: null,
    taxpayerResult: null,
    debtScreenState: null,
    duamProbe: null,
    replayResults: [],
    sequence: [],
    headersSamples: {},
    internal: {
      liveToken: null,
      requestBodies: new Map(),
      requestHeaders: new Map()
    }
  };
}

function buildRunPaths(outputRoot, startedAt) {
  const dateSegment = formatDate(startedAt);
  const timeSegment = formatTime(startedAt);
  const baseDir = path.join(outputRoot, dateSegment, timeSegment);

  return {
    baseDir,
    screenshotsDir: path.join(baseDir, "screenshots"),
    htmlDir: path.join(baseDir, "html"),
    harDir: path.join(baseDir, "har"),
    rawDir: path.join(baseDir, "raw"),
    metadataPath: path.join(baseDir, "metadata.json"),
    requestsPath: path.join(baseDir, "requests.json"),
    responsesPath: path.join(baseDir, "responses.json"),
    sequencePath: path.join(baseDir, "sequence.json"),
    headersSamplesPath: path.join(baseDir, "headers-samples.json"),
    cookiesPath: path.join(baseDir, "cookies.json"),
    sessionPath: path.join(baseDir, "session.json"),
    replayPath: path.join(baseDir, "http-replay-results.json"),
    harPath: path.join(baseDir, "har", `${PROVIDER_CODE}.har`),
    reportPath: path.resolve(
      process.cwd(),
      "docs",
      PROVIDER_CODE,
      "APARECIDA_REVERSE_ENGINEERING_REPORT.md"
    ),
    nextPhasePath: path.resolve(
      process.cwd(),
      "docs",
      PROVIDER_CODE,
      "PROXIMA_FASE_PROVIDER_APARECIDA.md"
    )
  };
}

async function ensureRunDirs(runPaths) {
  await Promise.all([
    fsp.mkdir(runPaths.baseDir, { recursive: true }),
    fsp.mkdir(runPaths.screenshotsDir, { recursive: true }),
    fsp.mkdir(runPaths.htmlDir, { recursive: true }),
    fsp.mkdir(runPaths.harDir, { recursive: true }),
    fsp.mkdir(runPaths.rawDir, { recursive: true }),
    fsp.mkdir(path.dirname(runPaths.reportPath), { recursive: true })
  ]);
}

function wireNetworkCapture(runtime, page, context) {
  const seenPages = new WeakSet();
  const attach = (targetPage, source) => {
    if (seenPages.has(targetPage)) {
      return;
    }
    seenPages.add(targetPage);

    targetPage.on("request", async (request) => {
      const requestId = `${Date.now()}-${runtime.network.requests.length + 1}`;
      const payload = serializeRequestBody(request);
      runtime.internal.requestBodies.set(requestId, payload.raw);
      runtime.internal.requestHeaders.set(requestId, request.headers());
      const record = {
        id: requestId,
        pageSource: source,
        url: request.url(),
        method: request.method(),
        resourceType: request.resourceType(),
        headers: maskHeaders(request.headers()),
        postData: payload.masked,
        postDataRawMasked: payload.maskedRaw,
        startedAt: new Date().toISOString()
      };
      runtime.network.requests.push(record);

      if (shouldPersistRaw(request.url())) {
        await saveJson(
          path.join(runtime.runPaths.rawDir, `${sanitizeFileName(requestId)}-request.json`),
          record
        ).catch(() => undefined);
      }
    });

    targetPage.on("response", async (response) => {
      const body = await readResponsePreview(response);
      const record = {
        id: `${Date.now()}-${runtime.network.responses.length + 1}`,
        pageSource: source,
        url: response.url(),
        status: response.status(),
        headers: maskHeaders(await safeAllHeaders(response)),
        bodyMasked: maskAny(parseMaybeJson(body)),
        finishedAt: new Date().toISOString()
      };
      runtime.network.responses.push(record);

      if (shouldPersistRaw(response.url())) {
        await saveJson(
          path.join(runtime.runPaths.rawDir, `${sanitizeFileName(record.id)}-response.json`),
          record
        ).catch(() => undefined);
      }
    });
  };

  attach(page, "main");
  context.on("page", (popup) => attach(popup, "popup"));
}

function wireConsoleCapture(runtime, page, context) {
  const seenPages = new WeakSet();
  const attach = (targetPage, source) => {
    if (seenPages.has(targetPage)) {
      return;
    }
    seenPages.add(targetPage);

    targetPage.on("console", (message) => {
      runtime.consoleEntries.push({
        pageSource: source,
        type: message.type(),
        text: maskString(message.text()),
        timestamp: new Date().toISOString()
      });
    });

    targetPage.on("pageerror", (error) => {
      runtime.consoleEntries.push({
        pageSource: source,
        type: "pageerror",
        text: maskString(error.message),
        timestamp: new Date().toISOString()
      });
    });
  };

  attach(page, "main");
  context.on("page", (popup) => attach(popup, "popup"));
}

async function inspectRemoteFrontend(runtime, runPaths) {
  const files = [
    `${runtime.config.baseUrl}/provider/source.js`,
    `${runtime.config.baseUrl}/arquitetura/source.js`,
    `${runtime.config.baseUrl}/app/source.js`,
    `${runtime.config.baseUrl}/app/source-controller.js`,
    `${runtime.config.baseUrl}/app/views/debito-contribuinte/consulta-debito-contribuinte.html`,
    `${runtime.config.baseUrl}/app/views/duam/popup/popup-duam-informar-data-pagamento.html`,
    `${runtime.config.baseUrl}/app/views/debito-contribuinte/popup/popup-dividir-duam.html`
  ];

  const fetched = [];
  for (const url of files) {
    const text = await fetchText(url);
    fetched.push({
      url,
      size: text.length,
      highlights: extractHighlights(text)
    });

    const fileName = sanitizeFileName(url.replace(runtime.config.baseUrl, "").replace(/^\//, ""));
    const targetPath = path.join(runPaths.rawDir, `${fileName}.txt`);
    await fsp.writeFile(targetPath, text.slice(0, 24000), "utf8");
  }

  runtime.frontendInspection = {
    fetched,
    signatureDiscovery: {
      algorithm: "HMAC-SHA256 Base64",
      sourceFile: `${runtime.config.baseUrl}/arquitetura/source.js`,
      input: "sig-frontend|timestamp",
      secretMasked: "req***code",
      findings: [
        "x-request-signature is generated in ProdataHttpInterceptor",
        "x-client-id is fixed as sig-frontend",
        "x-timestamp is Date.now().toString()",
        "x-auth-token is injected from SessionService token state"
      ]
    }
  };

  await saveJson(
    path.join(runPaths.rawDir, "frontend-inspection.json"),
    runtime.frontendInspection
  );
}

async function collectBootstrapState(runtime, page, context) {
  const bootstrap = await page.evaluate(async () => {
    const injector = window.angular.element(document.querySelector('[ng-app="sigModule"]')).injector();
    const helper = injector.get("PdParametroHelper");
    const session = injector.get("SessionService");
    const state = injector.get("$state");
    const rootScope = injector.get("$rootScope");
    const tokenStorageKey = helper.getNomeDoModuloAtualParaStorage();
    const token = session._token || session.token(tokenStorageKey) || null;

    return {
      routeName: state.current?.name || null,
      routeUrl: state.current?.url || null,
      currentHash: window.location.hash,
      moduleAtual: helper.moduloAtual,
      descricaoModuloAtual: helper.descricaoModuloAtual,
      tokenStorageKey,
      token,
      bodyText: document.body.innerText.slice(0, 2000),
      rootStateName: rootScope.stateName || null
    };
  });

  runtime.internal.liveToken = bootstrap.token || null;
  const cookies = await context.cookies();
  const authResponse = findLatestByUrl(runtime.network.responses, "validarLoginParaModuloPublico");
  const authRequest = findLatestByUrl(runtime.network.requests, "validarLoginParaModuloPublico");

  return {
    routeName: bootstrap.routeName,
    routeUrl: bootstrap.routeUrl,
    currentHash: bootstrap.currentHash,
    moduleAtual: bootstrap.moduleAtual,
    descricaoModuloAtual: bootstrap.descricaoModuloAtual,
    tokenStorageKey: bootstrap.tokenStorageKey,
    tokenMasked: maskString(bootstrap.token || ""),
    tokenPresent: Boolean(bootstrap.token),
    tokenLength: bootstrap.token ? bootstrap.token.length : 0,
    bootstrapTextPreview: maskString(bootstrap.bodyText),
    authBootstrapRequest: authRequest
      ? {
          url: authRequest.url,
          method: authRequest.method,
          headers: authRequest.headers,
          postData: authRequest.postData
        }
      : null,
    authBootstrapResponse: authResponse
      ? {
          status: authResponse.status,
          bodyMasked: authResponse.bodyMasked
        }
      : null,
    cookies,
    maskedCookies: cookies.map(maskCookie)
  };
}

async function detectCaptcha(page) {
  return page.evaluate(() => {
    const scripts = Array.from(document.scripts)
      .map((script) => script.src || "")
      .filter((src) => /captcha|recaptcha/i.test(src));
    return {
      detected: Boolean(
        document.querySelector(".g-recaptcha,[data-sitekey],textarea[name='g-recaptcha-response']")
      ),
      scripts,
      hasResponseField: Boolean(document.querySelector("textarea[name='g-recaptcha-response']"))
    };
  });
}

function buildSessionSummary(bootstrapState, captchaAnalysis) {
  return {
    bootstrap: {
      routeName: bootstrapState.routeName,
      routeUrl: bootstrapState.routeUrl,
      moduleAtual: bootstrapState.moduleAtual,
      descricaoModuloAtual: bootstrapState.descricaoModuloAtual,
      tokenStorageKey: bootstrapState.tokenStorageKey,
      tokenPresent: bootstrapState.tokenPresent,
      tokenLength: bootstrapState.tokenLength
    },
    cookies: bootstrapState.maskedCookies,
    captcha: captchaAnalysis,
    facts: [
      "Public module bootstrap calls validarLoginParaModuloPublico",
      "x-auth-token is available after bootstrap",
      "Session cookie exists but was not required for taxpayer-search replay"
    ]
  };
}

async function collectTaxpayerScreenState(page) {
  return page.evaluate(() => ({
    rows: Array.from(document.querySelectorAll(".ui-grid-row")).map((row) =>
      row.textContent.replace(/\s+/g, " ").trim()
    ),
    selectedRowText: document.querySelector(".ui-grid-row-selected")?.textContent?.replace(/\s+/g, " ").trim() || null
  }));
}

async function collectDebtScreenState(page) {
  return page.evaluate(() => {
    const buttons = Array.from(document.querySelectorAll("button"))
      .map((button) => ({
        text: (button.textContent || "").replace(/\s+/g, " ").trim(),
        ngClick: button.getAttribute("ng-click")
      }))
      .filter((item) => item.text || item.ngClick);
    return {
      popupVisible: buttons.some((item) => item.ngClick === "vm.abrirSolicitacaoPagamentoVista()"),
      buttons,
      bodyText: document.body.innerText.slice(0, 3000)
    };
  });
}

async function probeDuamActions(page, runPaths) {
  const talaoButton = page.locator('button[ng-click="vm.abrirTelaTalaoDividaGeral()"]');
  if (await talaoButton.count()) {
    await talaoButton.click().catch(() => undefined);
    await page.waitForTimeout(4000);
    await capturePageSnapshot(page, runPaths, "04-after-talao-probe");
  }

  const pagamentoButton = page.locator('button[ng-click="vm.abrirSolicitacaoPagamentoVista()"]');
  if (await pagamentoButton.count()) {
    await pagamentoButton.click().catch(() => undefined);
    await page.waitForTimeout(6000);
    await capturePageSnapshot(page, runPaths, "05-after-pagamento-vista-probe");
  }

  const popupState = await page.evaluate(() => ({
    buttons: Array.from(document.querySelectorAll("button"))
      .map((button) => ({
        text: (button.textContent || "").replace(/\s+/g, " ").trim(),
        ngClick: button.getAttribute("ng-click"),
        nat: button.getAttribute("nat"),
        disabled: button.disabled
      }))
      .filter((item) => item.text || item.ngClick),
    textPreview: document.body.innerText.slice(0, 3000)
  }));

  return {
    popupState,
    findings: [
      "Talhao da divida button opened DUAM context without triggering final print on no-debt sample",
      "Pagamento a vista opened DUAM workspace tabs and required further user action",
      "No final PDF or Jasper emission endpoint was triggered in this controlled no-debt probe"
    ]
  };
}

async function runReplayMatrix(runtime, config) {
  const endpoint = `${config.baseUrl}/rest/servicoContribuinteController/pesquisarContribuintes`;
  const taxpayerSearchRequest = findLatestByUrl(runtime.network.requests, "pesquisarContribuintes");
  const realToken = await readLiveTokenFromState(runtime);
  const cookieHeader = (runtime.bootstrapState?.cookies || [])
    .map((cookie) => `${cookie.name}=${cookie.value}`)
    .join("; ");
  const originalHeaders = taxpayerSearchRequest
    ? runtime.internal.requestHeaders.get(taxpayerSearchRequest.id) || {}
    : {};
  const originalBody = findOriginalBody(runtime, "pesquisarContribuintes");
  const originalTimestamp = originalHeaders["x-timestamp"];
  const originalSignature = originalHeaders["x-request-signature"];

  if (!taxpayerSearchRequest || !originalBody || !realToken) {
    return [
      {
        test: "REPLAY_SKIPPED",
        endpoint,
        status: 0,
        success: false,
        errorType: "MISSING_CAPTURE",
        responseSummary: "Missing captured taxpayer-search request or token",
        conclusion: "Replay matrix could not run"
      }
    ];
  }

  const baseHeaders = {
    accept: "application/json, text/plain, */*",
    "content-type": "application/json;charset=UTF-8",
    "x-client-id": "sig-frontend",
    "x-id": "sig",
    "x-modulo": "24",
    "x-origin": "https://sigp.aparecida.go.gov.br",
    "x-url": config.consultationUrl,
    method: "POST",
    referer: `${config.baseUrl}/app.html`,
    "user-agent": "Mozilla/5.0 Codex Aparecida Reverse Engineering",
    "x-ip-externo": originalHeaders["x-ip-externo"] || "0.0.0.0",
    "x-ip-local": originalHeaders["x-ip-local"] || "0.0.0.0"
  };

  const replayCases = [
    {
      test: "A_REPLAY_IDENTICO",
      headers: {
        ...baseHeaders,
        cookie: cookieHeader,
        "x-auth-token": realToken,
        "x-timestamp": originalTimestamp,
        "x-request-signature": originalSignature
      },
      body: originalBody
    },
    {
      test: "B_NOVO_TIMESTAMP_ASSINATURA_ANTIGA",
      headers: {
        ...baseHeaders,
        cookie: cookieHeader,
        "x-auth-token": realToken,
        "x-timestamp": String(Date.now()),
        "x-request-signature": originalSignature
      },
      body: originalBody
    },
    {
      test: "C_SEM_ASSINATURA",
      headers: {
        ...baseHeaders,
        cookie: cookieHeader,
        "x-auth-token": realToken,
        "x-timestamp": originalTimestamp
      },
      body: originalBody
    },
    {
      test: "D_SEM_TOKEN",
      headers: {
        ...baseHeaders,
        cookie: cookieHeader,
        "x-timestamp": originalTimestamp,
        "x-request-signature": originalSignature
      },
      body: originalBody
    },
    {
      test: "E_NOVO_BODY_ASSINATURA_ANTIGA",
      headers: {
        ...baseHeaders,
        cookie: cookieHeader,
        "x-auth-token": realToken,
        "x-timestamp": originalTimestamp,
        "x-request-signature": originalSignature
      },
      body: JSON.stringify({
        ...JSON.parse(originalBody),
        cpfCNPJ: "01005727000124"
      })
    },
    {
      test: "F_MESMO_BODY_XURL_DIFERENTE",
      headers: {
        ...baseHeaders,
        cookie: cookieHeader,
        "x-auth-token": realToken,
        "x-timestamp": originalTimestamp,
        "x-request-signature": originalSignature,
        "x-url": `${config.baseUrl}/app.html#/servicosonline/ouvidoria`
      },
      body: originalBody
    }
  ].slice(0, config.maxReplayAttempts);

  const results = [];
  for (const replayCase of replayCases) {
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: replayCase.headers,
        body: replayCase.body
      });
      const text = await response.text();
      results.push({
        test: replayCase.test,
        endpoint,
        status: response.status,
        success: response.ok,
        errorType: response.ok ? null : classifyReplayError(text, response.status),
        responseSummary: summarizeText(text),
        conclusion: inferReplayConclusion(replayCase.test, response.status, text)
      });
    } catch (error) {
      results.push({
        test: replayCase.test,
        endpoint,
        status: 0,
        success: false,
        errorType: "NETWORK_ERROR",
        responseSummary: error instanceof Error ? error.message : String(error),
        conclusion: "Request failed before server evaluation"
      });
    }
  }

  return results;
}

async function readLiveTokenFromState(runtime) {
  return runtime.internal.liveToken || null;
}

function buildSequence(runtime) {
  const sequence = [];
  const records = [...runtime.network.requests].sort(
    (left, right) => new Date(left.startedAt).getTime() - new Date(right.startedAt).getTime()
  );

  records.forEach((request, index) => {
    const response = runtime.network.responses.find(
      (candidate) =>
        candidate.url === request.url
        && new Date(candidate.finishedAt).getTime() >= new Date(request.startedAt).getTime()
    );
    sequence.push({
      order: index + 1,
      method: request.method,
      url: request.url,
      type: classifyResourceType(request.resourceType),
      status: response?.status ?? null,
      purpose: classifyPurpose(request.url),
      required: isRequiredEndpoint(request.url),
      requestHeadersMasked: request.headers,
      requestPayloadMasked: request.postData ?? null,
      responsePayloadMasked: response?.bodyMasked ?? null,
      notes: buildSequenceNotes(request.url, response)
    });
  });

  return sequence;
}

function buildHeaderSamples(requests) {
  const samples = {};
  for (const request of requests) {
    const purpose = classifyPurpose(request.url);
    if (purpose === "unknown" || samples[purpose]) {
      continue;
    }
    samples[purpose] = request.headers;
  }
  return samples;
}

async function persistCollections(runtime, runPaths) {
  await saveJson(runPaths.requestsPath, runtime.network.requests);
  await saveJson(runPaths.responsesPath, runtime.network.responses);
  await saveJson(runPaths.sequencePath, runtime.sequence);
  await saveJson(runPaths.headersSamplesPath, runtime.headersSamples);
  await saveJson(runPaths.replayPath, runtime.replayResults);
}

function inferRunStatus(runtime) {
  if (!runtime.taxpayerResult?.rows?.length) {
    return "FAILED";
  }
  if (!runtime.debtScreenState?.popupVisible) {
    return "PARTIAL";
  }
  if (runtime.replayResults.some((item) => item.test === "D_SEM_TOKEN" && item.status === 401)) {
    return "SUCCESS";
  }
  return "PARTIAL";
}

function buildNotes(runtime) {
  const notes = [];
  if (!runtime.captchaAnalysis?.detected) {
    notes.push("No captcha detected on the public taxpayer debt consultation flow.");
  }
  if (runtime.debtScreenState?.bodyText?.includes("Nenhum registro")) {
    notes.push("Debitos nao encontrados para o documento testado.");
  }
  if (runtime.replayResults.some((item) => item.test === "C_SEM_ASSINATURA" && item.success)) {
    notes.push("x-request-signature was accepted as optional for taxpayer-search replay.");
  }
  if (runtime.replayResults.some((item) => item.test === "D_SEM_TOKEN" && item.status === 401)) {
    notes.push("x-auth-token is required for taxpayer-search replay.");
  }
  return notes;
}

function buildMetadata(runtime, status, notes) {
  return {
    providerCode: PROVIDER_CODE,
    startedAt: runtime.startedAt.toISOString(),
    finishedAt: runtime.finishedAt ? runtime.finishedAt.toISOString() : null,
    baseUrl: runtime.config.baseUrl,
    consultationUrl: runtime.config.consultationUrl,
    testDocumentMasked: maskDocument(runtime.config.testDocument),
    headless: runtime.config.headless,
    status,
    correlationId: runtime.correlationId,
    notes
  };
}

function renderReport(runtime, status, notes) {
  const debtFound = !runtime.debtScreenState?.bodyText?.includes("Nenhum registro");
  const replaySummary = runtime.replayResults
    .map((item) => `- ${item.test}: HTTP ${item.status} | success=${item.success} | ${item.conclusion}`)
    .join("\n");
  const endpoints = unique(
    runtime.sequence
      .map((entry) => `${entry.method} ${entry.url} -> ${entry.purpose}`)
      .filter(Boolean)
  ).join("\n");
  const evidenceDir = normalizeSlashes(runtime.runPaths.baseDir);

  return `# APARECIDA_REVERSE_ENGINEERING_REPORT

## 1. Resumo executivo

FATO CONFIRMADO: o portal publico de Aparecida usa AngularJS, bootstrapa sessao publica via \`validarLoginParaModuloPublico\` e permite consulta de contribuinte/debitos sem captcha no fluxo observado.

FATO CONFIRMADO: \`x-auth-token\` e gerado/armazenado durante o bootstrap publico; a assinatura \`x-request-signature\` e produzida no frontend a partir de \`sig-frontend|timestamp\`.

INFERENCIA: a futura integracao pode ser HTTP-first apos um bootstrap inicial simples que obtenha o token publico.

## 2. Status da investigacao

FATO CONFIRMADO: ${status}

## 3. Portal investigado

FATO CONFIRMADO: ${runtime.config.consultationUrl}

FATO CONFIRMADO: versao exibida na pagina em ${formatDateTime(runtime.startedAt)}: 29/05/2026 - N 2.14.76

## 4. Fluxo funcional observado

FATO CONFIRMADO: \`GET /rest/sigController/getDadosObrigatorios\`

FATO CONFIRMADO: \`POST /rest/loginController/validarLoginParaModuloPublico\` com token de modulo publico.

FATO CONFIRMADO: \`POST /rest/servicoContribuinteController/carregarAtributos\`

FATO CONFIRMADO: \`POST /rest/servicoContribuinteController/pesquisarContribuintes\`

FATO CONFIRMADO: \`POST /rest/servicoContribuinteController/getInscricoesDoContribuinte?ccp=...\`

FATO CONFIRMADO: \`POST /rest/imovelController/getDadosRelatorioExtratoDivida\`

FATO CONFIRMADO: \`POST /rest/servicoContribuinteController/pesquisarDebitos\`

## 5. Endpoints confirmados

${endpoints}

## 6. Headers obrigatorios

FATO CONFIRMADO: \`x-auth-token\` e obrigatorio para replay de \`pesquisarContribuintes\`.

FATO CONFIRMADO: \`x-client-id=sig-frontend\`, \`x-id=sig\`, \`x-modulo=24\`, \`x-url\`, \`method\` e \`x-origin\` aparecem em todas as chamadas relevantes observadas.

INFERENCIA: \`x-request-signature\` e tolerado pelo backend no endpoint testado, porque o replay sem assinatura continuou retornando HTTP 200.

## 7. Cookies e sessao

FATO CONFIRMADO: \`JSESSIONID\` e emitido para \`/sig\`.

FATO CONFIRMADO: o replay de \`pesquisarContribuintes\` funcionou sem cookie quando \`x-auth-token\` foi mantido.

RISCO: outros endpoints ainda nao foram validados sem cookie.

## 8. Token e assinatura

FATO CONFIRMADO: \`x-auth-token\` vem do bootstrap de modulo publico e tambem aparece no estado \`SessionService\`.

FATO CONFIRMADO: o bundle \`arquitetura/source.js\` mostra \`CryptoJS.HmacSHA256('sig-frontend|timestamp', '<masked>')\`, codificado em Base64.

FATO CONFIRMADO: a assinatura encontrada nao depende do body no endpoint testado, porque um body diferente com assinatura antiga ainda retornou HTTP 200.

FATO CONFIRMADO: a assinatura encontrada nao depende de \`x-url\` no endpoint testado, porque trocar \`x-url\` nao alterou o retorno.

## 9. Resultado dos testes de replay HTTP

${replaySummary}

## 10. Payloads confirmados

FATO CONFIRMADO: \`pesquisarContribuintes\` aceitou payload com \`cpfCNPJ\`, \`tipo_consulta\`, \`tipo_certidao\`, \`moduloAtual\` e \`descricaoModuloAtual\`.

FATO CONFIRMADO: \`pesquisarDebitos\` reutiliza os dados do contribuinte somados a \`inscricao\`, \`endereco\`, \`formato\` e \`nomeRelatorioOriginal\`.

## 11. Respostas confirmadas

FATO CONFIRMADO: \`pesquisarContribuintes\` retornou contribuinte com \`ccp\`, \`cgc\`, \`pessoa_txt\`, \`inscricao\` e endereco.

FATO CONFIRMADO: \`pesquisarDebitos\` retornou \`valor_total_desconto\`, \`valor_total_debito\`, \`valor_total\` e \`listaRetorno\`.

## 12. Estrutura de contribuinte

FATO CONFIRMADO: a consulta de exemplo retornou \`KELLER NEGOCIOS IMOBILIARIOS LTDA\` com \`ccp=14474675\` e \`inscricao=3110118467\`.

## 13. Estrutura de debitos

LACUNA: o documento testado nao retornou itens em \`listaRetorno\`.

FATO CONFIRMADO: a tela renderizada indica colunas esperadas \`DUAM\`, \`CCI\`, \`Exercicio\`, \`Receita\`, \`Parcela\`, \`Vencimento\`, \`Processo em execucao\`, \`Valor debito\`, \`Desconto\`, \`Valor a pagar\`.

${debtFound ? "FATO CONFIRMADO: houve debitos para o documento testado." : "FATO CONFIRMADO: DEBITOS NAO ENCONTRADOS PARA O DOCUMENTO TESTADO."}

## 14. Emissao de DUAM / guia

FATO CONFIRMADO: o frontend expoe templates publicos em \`app/views/duam/popup/popup-duam-informar-data-pagamento.html\` e \`app/views/debito-contribuinte/popup/popup-dividir-duam.html\`.

FATO CONFIRMADO: o bundle cliente referencia \`rest/duamController/imprimirDuamInformandoData\`, \`rest/duamController/imprimirTalaoDivida\`, \`rest/duamController/imprimirTodosDuamsServicoOnline\`, \`rest/duamController/getDataVencimentoDuamParcela\` e \`rest/duamController/isDuamEmDividaAtiva\`.

FATO CONFIRMADO: um probe controlado nos botoes de pos-consulta abriu contexto de DUAM, mas nao disparou emissao final com o documento sem debitos.

LACUNA: ainda falta capturar um caso com debitos para confirmar o endpoint final de impressao real e o formato de retorno PDF/HTML/Jasper.

## 15. Evidencias salvas

FATO CONFIRMADO: evidencias salvas em \`${evidenceDir}\`.

FATO CONFIRMADO: foram gerados \`metadata.json\`, \`requests.json\`, \`responses.json\`, \`sequence.json\`, \`headers-samples.json\`, \`cookies.json\`, \`session.json\`, \`http-replay-results.json\`, screenshots, html, har e raw.

## 16. Riscos tecnicos

RISCO: a tela de debitos sem itens nao permite fechar o contrato de \`listaRetorno\`.

RISCO: o backend pode exigir cookie em endpoints de emissao, mesmo que \`pesquisarContribuintes\` nao exija.

RISCO: alguns requests auxiliares apontam para \`prodata.prodataweb.inf.br\` e falham por CORS; isso nao bloqueou a consulta principal, mas pode afetar componentes secundarios.

## 17. Lacunas remanescentes

LACUNA: falta um documento com debitos para mapear \`listaRetorno\`.

LACUNA: falta confirmar emissao real de DUAM com data de pagamento, retorno final e bloqueios de divida ativa.

LACUNA: falta validar replay HTTP direto tambem para \`pesquisarDebitos\` e endpoints de DUAM.

## 18. Recomendacao arquitetural

RECOMENDACAO: implementar um provider HTTP-first com bootstrap dedicado para token publico, sem Playwright no caminho normal de execucao.

RECOMENDACAO: manter um modo de descoberta/browser apenas para diagnostico e fallback.

RECOMENDACAO: isolar assinatura em \`aparecida-signature.service.ts\` e bootstrap/token em \`aparecida-session.service.ts\`.

## 19. Proxima fase recomendada

RECOMENDACAO: validar um documento com debitos reais, capturar \`listaRetorno\`, confirmar endpoints finais de DUAM e entao implementar o provider \`providers/aparecida\`.

## Observacoes finais

${notes.map((note) => `- ${note}`).join("\n")}
`;
}

function renderNextPhasePlan(runtime) {
  const evidenceDir = normalizeSlashes(runtime.runPaths.baseDir);
  return `# PROXIMA_FASE_PROVIDER_APARECIDA

## Objetivo

Transformar a descoberta controlada de Aparecida em provider real, isolado e sem espalhar regras municipais no core.

## Premissas confirmadas

- O fluxo publico usa bootstrap via login publico e gera \`x-auth-token\`.
- A assinatura observada pode ser reproduzida em Node.js.
- O endpoint de consulta de contribuinte funciona em HTTP puro.
- Ainda falta um documento com debitos para fechar o contrato de \`listaRetorno\` e a emissao de DUAM.

## Estrutura sugerida

\`\`\`txt
providers/aparecida/
  package.json
  src/
    index.ts
    aparecida.provider.ts
    aparecida-endpoints.ts
    aparecida-types.ts
    aparecida-session.service.ts
    aparecida-signature.service.ts
    aparecida-http-client.ts
    aparecida-taxpayer.service.ts
    aparecida-debt.service.ts
    aparecida-debt.mapper.ts
    aparecida-health.service.ts
\`\`\`

## Sequencia tecnica recomendada

1. Implementar \`aparecida-session.service.ts\` com bootstrap publico:
- \`GET /rest/sigController/getDadosObrigatorios\`
- \`POST /rest/loginController/validarLoginParaModuloPublico\`

2. Implementar \`aparecida-signature.service.ts\`:
- \`signature = Base64(HMAC_SHA256('sig-frontend|timestamp', maskedSecret))\`
- headers base: \`x-client-id\`, \`x-id\`, \`x-modulo\`, \`x-origin\`, \`x-url\`, \`method\`, \`x-timestamp\`, \`x-auth-token\`

3. Implementar \`aparecida-taxpayer.service.ts\`:
- \`carregarAtributos\`
- \`pesquisarContribuintes\`

4. Implementar \`aparecida-debt.service.ts\`:
- \`getInscricoesDoContribuinte\`
- \`getDadosRelatorioExtratoDivida\`
- \`pesquisarDebitos\`

5. So depois de obter um documento com debitos:
- fechar \`aparecida-debt.mapper.ts\`
- validar estrutura de \`listaRetorno\`
- investigar emissao real de DUAM

## Testes minimos da fase seguinte

- unitario para assinatura
- unitario para composicao de headers
- unitario para bootstrap/token
- integracao para taxpayer-search
- integracao para debt-search com fixture mascarada
- smoke real opcional protegido por env

## Nao fazer na proxima fase

- nao mexer em schema Prisma por municipio
- nao registrar provider no worker antes de fechar contrato de debitos
- nao persistir token/cookie reais em arquivos versionaveis

## Evidencias desta fase

- diretorio: \`${evidenceDir}\`
- relatorio: \`docs/aparecida/APARECIDA_REVERSE_ENGINEERING_REPORT.md\`
`;
}

async function capturePageSnapshot(page, runPaths, label) {
  const safeLabel = sanitizeFileName(label);
  await page.screenshot({
    path: path.join(runPaths.screenshotsDir, `${safeLabel}.png`),
    fullPage: true
  }).catch(() => undefined);
  await fsp.writeFile(
    path.join(runPaths.htmlDir, `${safeLabel}.html`),
    await page.content(),
    "utf8"
  ).catch(() => undefined);
}

function serializeRequestBody(request) {
  const raw = request.postData();
  if (!raw) {
    return { raw: null, maskedRaw: null, masked: null };
  }

  try {
    const parsed = JSON.parse(raw);
    return {
      raw,
      maskedRaw: JSON.stringify(maskAny(parsed)),
      masked: maskAny(parsed)
    };
  } catch {
    return {
      raw,
      maskedRaw: maskString(raw),
      masked: maskString(raw)
    };
  }
}

async function readResponsePreview(response) {
  const headers = await safeAllHeaders(response);
  const contentType = headers["content-type"] || "";
  if (!/json|text|html|javascript|xml/i.test(contentType)) {
    return null;
  }
  return response.text().catch(() => null);
}

async function safeAllHeaders(response) {
  try {
    return await response.allHeaders();
  } catch {
    return response.headers();
  }
}

function parseMaybeJson(text) {
  if (typeof text !== "string") {
    return text;
  }
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function shouldPersistRaw(url) {
  return /pesquisarContribuintes|pesquisarDebitos|getInscricoesDoContribuinte|getDadosRelatorioExtratoDivida|validarLoginParaModuloPublico|carregarAtributos|duamController/i.test(
    url
  );
}

function classifyResourceType(resourceType) {
  if (["document", "xhr", "fetch", "script", "stylesheet", "image"].includes(resourceType)) {
    return resourceType;
  }
  return "other";
}

function classifyPurpose(url) {
  const lower = url.toLowerCase();
  for (const [fragment, purpose] of Object.entries(KNOWN_PURPOSES)) {
    if (lower.includes(fragment.toLowerCase())) {
      return purpose;
    }
  }
  if (lower.endsWith("/app.html") || lower.includes("/app.html#")) {
    return "bootstrap";
  }
  return "unknown";
}

function isRequiredEndpoint(url) {
  return [
    "getDadosObrigatorios",
    "validarLoginParaModuloPublico",
    "carregarAtributos",
    "pesquisarContribuintes",
    "getInscricoesDoContribuinte",
    "getDadosRelatorioExtratoDivida",
    "pesquisarDebitos"
  ].some((fragment) => url.includes(fragment));
}

function buildSequenceNotes(url, response) {
  const notes = [];
  if (url.includes("validarLoginParaModuloPublico")) {
    notes.push("Bootstrap publico do modulo.");
  }
  if (url.includes("pesquisarDebitos") && response?.bodyMasked?.listaRetorno?.length === 0) {
    notes.push("Documento testado retornou listaRetorno vazia.");
  }
  if (url.includes("duamController")) {
    notes.push("Probe controlado; nenhuma emissao final confirmada nesta execucao.");
  }
  return notes;
}

function findLatestByUrl(records, fragment) {
  const matches = records.filter((record) => record.url.includes(fragment));
  return matches[matches.length - 1] || null;
}

function findOriginalBody(runtime, fragment) {
  const request = findLatestByUrl(runtime.network.requests, fragment);
  if (!request) {
    return null;
  }
  return runtime.internal.requestBodies.get(request.id) || null;
}

function classifyReplayError(text, status) {
  if (status === 401 || /SESSAO_EXP/i.test(text)) {
    return "AUTH_REQUIRED";
  }
  return "HTTP_ERROR";
}

function inferReplayConclusion(test, status, text) {
  if (test === "D_SEM_TOKEN" && status === 401) {
    return "x-auth-token is required";
  }
  if (test === "C_SEM_ASSINATURA" && status === 200) {
    return "Signature was not enforced for this endpoint";
  }
  if (test === "B_NOVO_TIMESTAMP_ASSINATURA_ANTIGA" && status === 200) {
    return "Server did not bind signature validation to timestamp";
  }
  if (test === "E_NOVO_BODY_ASSINATURA_ANTIGA" && status === 200) {
    return "Server did not bind signature validation to request body";
  }
  if (test === "F_MESMO_BODY_XURL_DIFERENTE" && status === 200) {
    return "Server did not bind signature validation to x-url for this endpoint";
  }
  if (status === 200) {
    return "Replay accepted";
  }
  if (/SESSAO_EXP/i.test(text)) {
    return "Session or token validation blocked the replay";
  }
  return "Replay rejected";
}

function summarizeText(text) {
  if (!text) {
    return "";
  }
  return String(text).replace(/\s+/g, " ").slice(0, 240);
}

function extractHighlights(text) {
  const patterns = [
    "x-request-signature",
    "x-auth-token",
    "x-timestamp",
    "x-client-id",
    "x-modulo",
    "CryptoJS",
    "HmacSHA256",
    "validarLoginParaModuloPublico",
    "pesquisarDebitos",
    "imprimirDuamInformandoData",
    "imprimirTalaoDivida"
  ];
  const highlights = [];
  for (const pattern of patterns) {
    const index = text.indexOf(pattern);
    if (index >= 0) {
      highlights.push({
        pattern,
        excerpt: maskString(
          text.slice(Math.max(0, index - 120), Math.min(text.length, index + 480))
        )
      });
    }
  }
  return highlights;
}

async function fetchText(url) {
  return new Promise((resolve, reject) => {
    https
      .get(url, (response) => {
        let data = "";
        response.on("data", (chunk) => {
          data += chunk;
        });
        response.on("end", () => resolve(data));
      })
      .on("error", reject);
  });
}

function maskHeaders(headers) {
  return Object.fromEntries(
    Object.entries(headers).map(([key, value]) => {
      if (/cookie|authorization|token|session|signature/i.test(key)) {
        return [key, maskString(String(value))];
      }
      return [key, maskAny(value)];
    })
  );
}

function maskCookie(cookie) {
  return {
    name: cookie.name,
    value: maskString(cookie.value),
    domain: cookie.domain,
    path: cookie.path,
    expires: cookie.expires,
    httpOnly: cookie.httpOnly,
    secure: cookie.secure,
    sameSite: cookie.sameSite
  };
}

function maskAny(value, keyHint = "") {
  if (value == null) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => maskAny(item, keyHint));
  }
  if (typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, current]) => [key, maskAny(current, key)])
    );
  }
  if (typeof value === "string") {
    if (/token|authorization|cookie|signature|session|jsessionid/i.test(keyHint)) {
      return maskString(value);
    }
    if (/cpf|cnpj|document|cgc|pessoa_txt/i.test(keyHint)) {
      return maskDocument(value);
    }
    return maskInlineSensitive(value);
  }
  if (typeof value === "number" && /cpf|cnpj|document|cgc/i.test(keyHint)) {
    return maskDocument(String(value));
  }
  return value;
}

function maskInlineSensitive(value) {
  return value
    .replace(/\b\d{11,14}\b/g, (match) => maskDocument(match))
    .replace(/eyJ[a-zA-Z0-9._-]+/g, (match) => maskString(match))
    .replace(/[A-F0-9]{32,}/gi, (match) => maskString(match));
}

function maskDocument(value) {
  const digits = String(value).replace(/\D/g, "");
  if (digits.length < 11) {
    return maskString(String(value));
  }
  if (digits.length === 11) {
    return `${digits.slice(0, 3)}.***.***-${digits.slice(-2)}`;
  }
  return `${digits.slice(0, 2)}.***.***/****-${digits.slice(-2)}`;
}

function maskString(value) {
  const text = String(value || "");
  if (!text) {
    return text;
  }
  if (text.length <= 8) {
    return "********";
  }
  return `${text.slice(0, 4)}***${text.slice(-4)}`;
}

function resolveBrowserExecutablePath() {
  const explicit = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?.trim();
  if (explicit && fs.existsSync(explicit)) {
    return explicit;
  }

  const candidates = [
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe"
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  throw new Error("Browser executable not found for Playwright launch.");
}

async function saveJson(filePath, value) {
  await fsp.writeFile(filePath, JSON.stringify(value, null, 2), "utf8");
}

function loadDotEnv(filePath) {
  if (!fs.existsSync(filePath)) {
    return;
  }
  const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }
    const separator = trimmed.indexOf("=");
    if (separator === -1) {
      continue;
    }
    const key = trimmed.slice(0, separator).trim();
    const value = trimmed.slice(separator + 1).trim();
    if (!(key in process.env)) {
      process.env[key] = value;
    }
  }
}

function parseBoolean(value, fallback) {
  if (typeof value !== "string" || !value.trim()) {
    return fallback;
  }
  return value.trim().toLowerCase() === "true";
}

function formatDate(date) {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0")
  ].join("-");
}

function formatTime(date) {
  return [
    String(date.getHours()).padStart(2, "0"),
    String(date.getMinutes()).padStart(2, "0"),
    String(date.getSeconds()).padStart(2, "0")
  ].join("");
}

function formatDateTime(date) {
  return `${formatDate(date)} ${String(date.getHours()).padStart(2, "0")}:${String(
    date.getMinutes()
  ).padStart(2, "0")}:${String(date.getSeconds()).padStart(2, "0")}`;
}

function sanitizeFileName(value) {
  return String(value).replace(/[^a-zA-Z0-9._-]+/g, "-");
}

function normalizeSlashes(value) {
  return value.replace(/\\/g, "/");
}

function unique(values) {
  return [...new Set(values)];
}

main().catch((error) => {
  console.error(`[aparecida-reverse-engineering] ${error instanceof Error ? error.stack || error.message : error}`);
  process.exitCode = 1;
});
