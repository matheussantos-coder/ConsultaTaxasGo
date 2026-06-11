const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");

const { chromium } = require(path.resolve(
  process.cwd(),
  "providers",
  "goiania",
  "node_modules",
  "playwright"
));

const DEFAULT_BASE_URL = "https://sigp.aparecida.go.gov.br/sig";
const DEFAULT_CONSULTATION_URL = `${DEFAULT_BASE_URL}/app.html#/servicosonline/debito-contribuinte`;
const DEFAULT_OUTPUT_ROOT = "storage/reverse-engineering/aparecida/fase-3b";
const FRONTEND_ASSETS = [
  {
    kind: "controller-js",
    name: "popup-duam-informar-data-pagamento-controller.js",
    url: `${DEFAULT_BASE_URL}/app/views/duam/popup/popup-duam-informar-data-pagamento-controller.js`
  },
  {
    kind: "view-html",
    name: "popup-duam-informar-data-pagamento.html",
    url: `${DEFAULT_BASE_URL}/app/views/duam/popup/popup-duam-informar-data-pagamento.html`
  },
  {
    kind: "controller-js",
    name: "popup-talao-divida-geral-controller.js",
    url: `${DEFAULT_BASE_URL}/app/views/talao-divida-geral/popup-talao-divida-geral-controller.js`
  },
  {
    kind: "view-html",
    name: "popup-talao-divida-geral.html",
    url: `${DEFAULT_BASE_URL}/app/views/talao-divida-geral/popup-talao-divida-geral.html`
  },
  {
    kind: "controller-js",
    name: "popup-dividir-duam-controller.js",
    url: `${DEFAULT_BASE_URL}/app/views/debito-contribuinte/popup/popup-dividir-duam-controller.js`
  },
  {
    kind: "view-html",
    name: "popup-dividir-duam.html",
    url: `${DEFAULT_BASE_URL}/app/views/debito-contribuinte/popup/popup-dividir-duam.html`
  }
];
const CANDIDATE_ENDPOINTS = [
  "POST /sig/rest/duamController/carregarAtributos",
  "GET /sig/rest/duamController/getGerarPixParam",
  "POST /sig/rest/duamController/imprimirDuamInformandoData",
  "POST /sig/rest/duamController/imprimirTalaoDivida",
  "POST /sig/rest/duamController/imprimirTodosDuamsServicoOnline",
  "POST /sig/rest/duamController/getDataVencimentoDuamParcela",
  "POST /sig/rest/duamController/isDuamEmDividaAtiva"
];

async function main() {
  loadDotEnv(path.resolve(process.cwd(), ".env"));

  const startedAt = new Date();
  const config = readConfig();
  const runPaths = buildRunPaths(config.outputRoot, startedAt);
  await ensureRunDirs(runPaths);

  const runtime = createRuntime(config, startedAt, runPaths);
  await writeAllArtifacts(runtime);

  try {
    runtime.frontendAssets = await inspectFrontendAssets(runtime);
    runtime.endpointAnalysis = buildEndpointAnalysis(runtime);
    runtime.responseAnalysis = buildResponseAnalysis(runtime);
    runtime.paymentDateAnalysis = buildPaymentDateAnalysis(runtime);
    runtime.pixAnalysis = buildPixAnalysis(runtime);
    runtime.artifactAnalysis = await buildArtifactAnalysis(runtime);
    runtime.guideOutputMetadata = buildGuideOutputMetadata(runtime);
    runtime.requestSequence = buildRequestSequence(runtime);
    runtime.headerSamples = buildHeaderSamples(runtime);
    runtime.cookiesMasked = [];

    if (!config.enabled) {
      runtime.status = "SKIPPED_DISCOVERY_DISABLED";
      runtime.notes.push("APARECIDA_DUAM_DISCOVERY_ENABLED=false");
      return;
    }

    if (!config.liveSmokeEnabled) {
      runtime.status = "BLOCKED_LIVE_SMOKE_DISABLED";
      runtime.notes.push("APARECIDA_ENABLE_LIVE_SMOKE=false");
      return;
    }

    if (!config.testDocument) {
      runtime.status = "BLOCKED_MISSING_TEST_DOCUMENT";
      runtime.notes.push("APARECIDA_TEST_DOCUMENT not configured");
      return;
    }

    await executeLiveDiscovery(runtime);

    runtime.endpointAnalysis = buildEndpointAnalysis(runtime);
    runtime.responseAnalysis = buildResponseAnalysis(runtime);
    runtime.paymentDateAnalysis = buildPaymentDateAnalysis(runtime);
    runtime.pixAnalysis = buildPixAnalysis(runtime);
    runtime.artifactAnalysis = await buildArtifactAnalysis(runtime);
    runtime.guideOutputMetadata = buildGuideOutputMetadata(runtime);
    runtime.requestSequence = buildRequestSequence(runtime);
    runtime.headerSamples = buildHeaderSamples(runtime);
    runtime.cookiesMasked = maskCookies(runtime.browserState.cookies);
    runtime.replayResults = await runReplayMatrix(runtime);
    runtime.responseAnalysis = buildResponseAnalysis(runtime);
    runtime.status = inferStatus(runtime);
  } catch (error) {
    runtime.status = "FAILED";
    runtime.notes.push(error instanceof Error ? error.message : String(error));
    throw error;
  } finally {
    runtime.finishedAt = new Date();
    await writeAllArtifacts(runtime);
  }
}

function readConfig() {
  return {
    baseUrl: process.env.APARECIDA_BASE_URL?.trim() || DEFAULT_BASE_URL,
    consultationUrl: process.env.APARECIDA_CONSULTATION_URL?.trim() || DEFAULT_CONSULTATION_URL,
    testDocument: process.env.APARECIDA_TEST_DOCUMENT?.trim() || "",
    enabled: parseBoolean(process.env.APARECIDA_DUAM_DISCOVERY_ENABLED, false),
    liveSmokeEnabled: parseBoolean(process.env.APARECIDA_ENABLE_LIVE_SMOKE, false),
    headless: parseBoolean(process.env.APARECIDA_DUAM_DISCOVERY_HEADLESS, false),
    singleDuamOnly: parseBoolean(process.env.APARECIDA_DUAM_DISCOVERY_SINGLE_DUAM_ONLY, true),
    outputRoot: path.resolve(
      process.cwd(),
      process.env.APARECIDA_DUAM_DISCOVERY_OUTPUT_DIR?.trim() || DEFAULT_OUTPUT_ROOT
    ),
    requestTimeoutMs: Number(process.env.APARECIDA_REQUEST_TIMEOUT_MS || "30000")
  };
}

function createRuntime(config, startedAt, runPaths) {
  return {
    config,
    startedAt,
    finishedAt: null,
    runPaths,
    status: "INITIALIZED",
    notes: [],
    frontendAssets: [],
    browserState: {
      token: null,
      cookies: [],
      selectedTaxpayer: null,
      debts: [],
      selectedDebt: null,
      selectedDebtRowText: null
    },
    network: {
      requests: [],
      responses: [],
      requestBodies: new Map(),
      requestHeaders: new Map()
    },
    captures: {
      popups: [],
      downloads: [],
      artifacts: [],
      htmlSnapshots: []
    },
    endpointAnalysis: [],
    responseAnalysis: {
      finalEmissionEndpoint: null,
      finalEmissionFormat: "unknown",
      httpFirstPossible: null,
      browserAssistedRequired: null,
      requiresCookie: null,
      requiresToken: null,
      requiresSignature: null,
      requiresPaymentDate: null,
      pixObserved: null,
      activeDebtValidationObserved: null,
      notes: []
    },
    paymentDateAnalysis: {
      requiresPaymentDate: null,
      dateFormat: "",
      validationEndpoint: "",
      acceptedDateSampleMasked: "",
      rejectedCases: []
    },
    pixAnalysis: {
      endpointObserved: false,
      pixEnabled: null,
      parameterScope: "unknown",
      hasQrCode: null,
      embeddedInGuide: null,
      mandatory: null,
      notes: []
    },
    artifactAnalysis: {
      foundPdf: false,
      foundHtml: false,
      foundBlob: false,
      foundJasper: false,
      contentType: "",
      contentDisposition: "",
      sourceEndpoint: "",
      savedPath: "",
      fileSizeBytes: 0,
      sha256: "",
      notes: []
    },
    guideOutputMetadata: {
      type: "unknown",
      filePath: "",
      sourceEndpoint: "",
      browserAssisted: null,
      metadata: {}
    },
    replayResults: [],
    requestSequence: [],
    headerSamples: {},
    cookiesMasked: []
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
    downloadsDir: path.join(baseDir, "downloads"),
    pdfDir: path.join(baseDir, "pdf"),
    metadataPath: path.join(baseDir, "metadata.json"),
    requestSequencePath: path.join(baseDir, "duam-request-sequence.json"),
    endpointsPath: path.join(baseDir, "duam-endpoints.json"),
    replayResultsPath: path.join(baseDir, "duam-http-replay-results.json"),
    responseAnalysisPath: path.join(baseDir, "duam-response-analysis.json"),
    artifactAnalysisPath: path.join(baseDir, "duam-artifact-analysis.json"),
    guideOutputMetadataPath: path.join(baseDir, "guide-output-metadata.json"),
    cookiesMaskedPath: path.join(baseDir, "cookies-masked.json"),
    headerSamplesPath: path.join(baseDir, "headers-samples-masked.json"),
    harPath: path.join(baseDir, "har", "aparecida-duam-discovery.har"),
    rawOutputPath: path.join(baseDir, "raw", "duam-output.raw"),
    htmlSamplePath: path.join(baseDir, "html", "duam-sample.html"),
    pdfSamplePath: path.join(baseDir, "pdf", "duam-sample-masked.pdf")
  };
}

async function ensureRunDirs(runPaths) {
  await Promise.all([
    fsp.mkdir(runPaths.baseDir, { recursive: true }),
    fsp.mkdir(runPaths.screenshotsDir, { recursive: true }),
    fsp.mkdir(runPaths.htmlDir, { recursive: true }),
    fsp.mkdir(runPaths.harDir, { recursive: true }),
    fsp.mkdir(runPaths.rawDir, { recursive: true }),
    fsp.mkdir(runPaths.downloadsDir, { recursive: true }),
    fsp.mkdir(runPaths.pdfDir, { recursive: true })
  ]);
}

async function inspectFrontendAssets(runtime) {
  const assets = [];
  for (const asset of FRONTEND_ASSETS) {
    try {
      const response = await fetch(asset.url);
      const text = await response.text();
      const localPath = path.join(runtime.runPaths.rawDir, asset.name);
      await fsp.writeFile(localPath, text, "utf8");
      assets.push({
        ...asset,
        status: response.status,
        contentType: response.headers.get("content-type") || "",
        savedPath: normalizeSlashes(localPath),
        extracted: extractAssetSignals(asset.name, text)
      });
    } catch (error) {
      assets.push({
        ...asset,
        status: 0,
        contentType: "",
        savedPath: "",
        extracted: {},
        error: error instanceof Error ? error.message : String(error)
      });
    }
  }
  return assets;
}

function extractAssetSignals(name, text) {
  const signals = {};
  if (name.includes("popup-duam-informar-data-pagamento-controller")) {
    signals.containsPrintCall = text.includes("imprimirDuamInformandoData");
    signals.containsDueDateCall = text.includes("getDataVencimentoDuamParcela");
    signals.containsActiveDebtCall = text.includes("getDuamDividaAtiva") || text.includes("isDuamEmDividaAtiva");
    signals.containsPixCall = text.includes("getGerarPixParam") || text.includes("gerarPix");
    signals.containsPdfFormat = text.includes('"PDF"');
  }
  if (name.includes("popup-talao-divida-geral-controller")) {
    signals.containsBatchPrint = text.includes("imprimirTodosDuamsServicoOnline");
    signals.containsJasperBranch = text.includes('"jasper"');
    signals.containsPixCall = text.includes("getGerarPixParam") || text.includes("gerarPixTalaoDividaGeral");
  }
  if (name.includes("popup-duam-informar-data-pagamento.html")) {
    signals.containsPrintButton = text.includes("popupInformarDataPagamentoImprimir");
    signals.containsPreviewButton = text.includes("Prévia do valor") || text.includes("Previa do valor");
  }
  return signals;
}

async function executeLiveDiscovery(runtime) {
  let browser;
  let context;
  let page;

  try {
    browser = await chromium.launch({
      headless: runtime.config.headless,
      executablePath: resolveBrowserExecutablePath()
    });

    context = await browser.newContext({
      acceptDownloads: true,
      ignoreHTTPSErrors: true,
      recordHar: {
        path: runtime.runPaths.harPath,
        content: "embed",
        mode: "full"
      },
      viewport: runtime.config.headless ? { width: 1440, height: 980 } : null
    });

    page = await context.newPage();
    wireNetworkCapture(runtime, context, page);
    wireDownloadCapture(runtime, context);

    await page.goto(runtime.config.consultationUrl, {
      waitUntil: "domcontentloaded",
      timeout: 120000
    });
    await page.waitForTimeout(8000);
    await captureSnapshot(runtime, page, "01-landing");

    await fillSearchDocument(page, runtime.config.testDocument);
    await clickSearch(page);
    await page.waitForTimeout(7000);
    await captureSnapshot(runtime, page, "02-after-taxpayer-search");

    runtime.browserState.selectedTaxpayer = await collectSelectedTaxpayer(page, runtime);

    await clickShowDebts(page);
    await page.waitForTimeout(10000);
    await captureSnapshot(runtime, page, "03-after-debt-search");

    runtime.browserState.debts = extractDebtsFromResponses(runtime);
    runtime.browserState.selectedDebt = runtime.browserState.debts[0] || null;
    if (!runtime.browserState.selectedDebt) {
      runtime.notes.push("No debt item found in captured pesquisarDebitos response");
      return;
    }

    await selectFirstDebtRow(page, runtime);
    await openSingleDuamFlow(page);
    await page.waitForTimeout(7000);
    await captureSnapshot(runtime, page, "04-popup-duam-open");

    await capturePopupState(runtime, page, "duam-popup");
    await runPagamentoVistaFlow(runtime, page);
    await page.waitForTimeout(12000);
    await captureSnapshot(runtime, page, "05-after-print-attempt");

    runtime.browserState.cookies = await context.cookies();
    runtime.browserState.token = extractToken(runtime);
  } finally {
    if (context) {
      await context.close().catch(() => undefined);
    }
    if (browser) {
      await browser.close().catch(() => undefined);
    }
  }
}

function wireNetworkCapture(runtime, context, page) {
  const seenPages = new WeakSet();
  const attach = (targetPage, source) => {
    if (seenPages.has(targetPage)) {
      return;
    }
    seenPages.add(targetPage);

    targetPage.on("request", (request) => {
      const id = `${Date.now()}-${runtime.network.requests.length + 1}`;
      runtime.network.requestBodies.set(id, request.postData() || null);
      runtime.network.requestHeaders.set(id, request.headers());
      runtime.network.requests.push({
        id,
        source,
        url: request.url(),
        method: request.method(),
        resourceType: request.resourceType(),
        headers: maskHeaders(request.headers()),
        postDataMasked: maskMaybeJsonOrText(request.postData() || null),
        startedAt: new Date().toISOString()
      });
    });

    targetPage.on("response", async (response) => {
      const request = response.request();
      const matchingRequest = [...runtime.network.requests]
        .reverse()
        .find((entry) => entry.url === request.url() && entry.method === request.method());
      const headers = await safeAllHeaders(response);
      const bodyBuffer = await response.body().catch(() => null);
      const contentType = headers["content-type"] || "";
      const contentDisposition = headers["content-disposition"] || "";
      const isBinary = isBinaryContent(contentType, contentDisposition);
      const bodyText = bodyBuffer && !isBinary ? bodyBuffer.toString("utf8") : null;
      const maskedBody = bodyText == null ? null : maskMaybeJsonOrText(bodyText);

      const record = {
        requestId: matchingRequest?.id || null,
        source,
        url: response.url(),
        status: response.status(),
        ok: response.ok(),
        headers: maskHeaders(headers),
        contentType,
        contentDisposition,
        bodyMasked: maskedBody,
        finishedAt: new Date().toISOString()
      };
      runtime.network.responses.push(record);

    if (shouldPersistRawResponse(response.url(), contentType, contentDisposition)) {
        await persistRawResponse(runtime, response.url(), contentType, bodyBuffer, maskedBody);
      }

      if (bodyBuffer && isGuideArtifactCandidate(response.url(), contentType, contentDisposition, bodyText)) {
        await persistArtifactCandidate(runtime, {
          kind: classifyArtifactKind(response.url(), contentType, contentDisposition, bodyText),
          source: "response",
          sourceEndpoint: response.url(),
          contentType,
          contentDisposition,
          bodyBuffer,
          textPreview: summarizeText(bodyText),
          notes: []
        });
      }
    });

    targetPage.on("popup", async (popup) => {
      runtime.captures.popups.push({
        source: "popup-event",
        url: popup.url(),
        openedAt: new Date().toISOString()
      });
      await popup.waitForLoadState("domcontentloaded", { timeout: 20000 }).catch(() => undefined);
      await captureSnapshot(runtime, popup, `popup-${runtime.captures.popups.length}`);
      const htmlPath = path.join(runtime.runPaths.htmlDir, `popup-${runtime.captures.popups.length}.html`);
      const html = await popup.content().catch(() => "");
      if (html) {
        await fsp.writeFile(htmlPath, html, "utf8");
        await persistArtifactCandidate(runtime, {
          kind: html.toLowerCase().includes("jasper") ? "jasper" : "html",
          source: "popup",
          sourceEndpoint: popup.url(),
          contentType: "text/html",
          contentDisposition: "",
          bodyBuffer: Buffer.from(html, "utf8"),
          textPreview: summarizeText(html),
          notes: ["Popup page captured"]
        });
      }
    });
  };

  attach(page, "main");
  context.on("page", (popup) => attach(popup, "context-page"));
}

function wireDownloadCapture(runtime, context) {
  context.on("download", async (download) => {
    const suggestedName = sanitizeFileName(download.suggestedFilename() || "download.bin");
    const targetPath = path.join(runtime.runPaths.downloadsDir, suggestedName);
    await download.saveAs(targetPath).catch(() => undefined);
    const stat = await safeStat(targetPath);
    runtime.captures.downloads.push({
      url: download.url(),
      suggestedFilename: suggestedName,
      savedPath: normalizeSlashes(targetPath),
      size: stat?.size || 0
    });
    if (stat?.size) {
      const buffer = await fsp.readFile(targetPath);
      await persistArtifactCandidate(runtime, {
        kind: inferKindFromFileName(suggestedName),
        source: "download",
        sourceEndpoint: download.url(),
        contentType: inferContentTypeFromFileName(suggestedName),
        contentDisposition: `attachment; filename=${suggestedName}`,
        bodyBuffer: buffer,
        textPreview: null,
        notes: ["Playwright download captured"]
      });
    }
  });
}

async function fillSearchDocument(page, value) {
  const selectors = [
    'input[id="62inputText"]',
    'input[ng-model*="cpfCNPJ"]',
    'input[type="text"]'
  ];
  for (const selector of selectors) {
    const locator = page.locator(selector).first();
    if (await locator.count()) {
      await locator.fill(value);
      return;
    }
  }
  throw new Error("Search document input not found");
}

async function clickSearch(page) {
  const buttonByRole = page.getByRole("button", { name: /Pesquisar/i }).first();
  if (await buttonByRole.count()) {
    await buttonByRole.click();
    return;
  }
  const selector = page.locator("button").filter({ hasText: /Pesquisar/i }).first();
  if (await selector.count()) {
    await selector.click();
    return;
  }
  throw new Error("Search button not found");
}

async function clickShowDebts(page) {
  const selector = page.locator("button").filter({ hasText: /Exibir/i }).first();
  if (await selector.count()) {
    await selector.click();
    return;
  }
  throw new Error("Show debts button not found");
}

async function collectSelectedTaxpayer(page, runtime) {
  const rows = await page.locator(".ui-grid-row").allTextContents().catch(() => []);
  const rowText = rows.map((item) => item.replace(/\s+/g, " ").trim()).find(Boolean) || null;
  const lastResponse = findLatestResponseByUrl(runtime, "pesquisarContribuintes");
  const parsed = parseMaybeJson(lastResponse?.bodyMasked || null);
  const taxpayer = Array.isArray(parsed) ? parsed[0] : null;
  if (taxpayer && typeof taxpayer === "object") {
    return taxpayer;
  }
  return rowText ? { rowText } : null;
}

function extractDebtsFromResponses(runtime) {
  const response = findLatestResponseByUrl(runtime, "pesquisarDebitos");
  const parsed = parseMaybeJson(response?.bodyMasked || null);
  if (parsed && typeof parsed === "object" && Array.isArray(parsed.listaRetorno)) {
    return parsed.listaRetorno;
  }
  return [];
}

async function selectFirstDebtRow(page, runtime) {
  const row = page.locator(".ui-grid-render-container-body .ui-grid-row").first();
  if (await row.count()) {
    runtime.browserState.selectedDebtRowText = ((await row.textContent()) || "").replace(/\s+/g, " ").trim();
    await row.click();
    return;
  }
  runtime.notes.push("Debt row selector not found; continuing with controller-level endpoint capture only");
}

async function openSingleDuamFlow(page) {
  const printIconSelectors = [
    'button[title="Imprimir duam"]',
    'button[title*="Imprimir"]',
    '.ui-grid-row button[title*="Imprimir"]',
    '.ui-grid-row .btn-info',
    '.ui-grid-row button:has(i.fa-print)'
  ];
  for (const selector of printIconSelectors) {
    const locator = page.locator(selector).first();
    if (await locator.count()) {
      await locator.click({ force: true }).catch(async () => {
        await locator.evaluate((element) => element.click());
      });
      return;
    }
  }

  const selectors = [
    'button[ng-click="vm.abrirSolicitacaoPagamentoVista()"]',
    'button[ng-click*="PagamentoVista"]',
    'button[ng-click*="InformarDataPagamento"]'
  ];
  for (const selector of selectors) {
    const locator = page.locator(selector).first();
    if (await locator.count()) {
      await locator.click();
      return;
    }
  }

  const textButton = page.locator("button").filter({ hasText: /Pagamento|Vista|DUAM|Imprimir/i }).first();
  if (await textButton.count()) {
    await textButton.click();
    return;
  }

  throw new Error("Single DUAM flow button not found");
}

async function capturePopupState(runtime, page, label) {
  const snapshot = await page.evaluate(() => ({
    title: document.title,
    bodyPreview: document.body.innerText.slice(0, 4000),
    buttons: Array.from(document.querySelectorAll("button"))
      .map((button) => ({
        text: (button.textContent || "").replace(/\s+/g, " ").trim(),
        nat: button.getAttribute("nat"),
        ngClick: button.getAttribute("ng-click"),
        disabled: button.disabled
      }))
      .filter((button) => button.text || button.nat || button.ngClick),
    inputs: Array.from(document.querySelectorAll("input"))
      .map((input) => ({
        type: input.getAttribute("type"),
        value: input.value,
        placeholder: input.getAttribute("placeholder"),
        nat: input.getAttribute("nat"),
        ngModel: input.getAttribute("ng-model"),
        disabled: input.disabled
      }))
  })).catch(() => null);

  if (!snapshot) {
    return;
  }

  runtime.captures.htmlSnapshots.push({
    label,
    snapshot
  });

  await saveJson(
    path.join(runtime.runPaths.rawDir, `${sanitizeFileName(label)}-snapshot.json`),
    maskAny(snapshot)
  );
}

async function runPagamentoVistaFlow(runtime, page) {
  const activeModal = page.locator('div[uib-modal-window].in').last();
  const selectedDebt = runtime.browserState.selectedDebt;

  if (await activeModal.count()) {
    const printButton = activeModal.locator(
      'button[nat="popupInformarDataPagamentoImprimir"], md-button[nat="popupInformarDataPagamentoImprimir"]'
    ).first();

    if (await printButton.count()) {
      if (selectedDebt?.vencimento) {
        const dateField = activeModal.locator('input[placeholder="__/__/____"]').last();
        if (await dateField.count()) {
          await dateField.fill(formatDateForUi(selectedDebt.vencimento)).catch(() => undefined);
          await page.waitForTimeout(500);
        }
      }
      await printButton.click({ force: true }).catch(async () => {
        await printButton.evaluate((element) => element.click());
      });
      await page.waitForTimeout(10000);
      await captureSnapshot(runtime, page, "06-after-duam-print");
      return;
    }

    const searchButton = activeModal.locator("button").filter({ hasText: /^Pesquisar$/i }).first();
    if (selectedDebt?.vencimento) {
      const dateField = activeModal.locator('input[placeholder="__/__/____"]').nth(2);
      if (await dateField.count()) {
        await dateField.fill(formatDateForUi(selectedDebt.vencimento)).catch(() => undefined);
        await page.waitForTimeout(500);
      }
    }
    if (await searchButton.count()) {
      await searchButton.click({ force: true }).catch(async () => {
        await searchButton.evaluate((element) => element.click());
      });
      await page.waitForTimeout(6000);
      await captureSnapshot(runtime, page, "05-after-pagamento-pesquisar");
    }

    const generateButton = activeModal.locator("button").filter({ hasText: /^Gerar$/i }).first();
    if (await generateButton.count()) {
      await generateButton.waitFor({ state: "visible", timeout: 20000 }).catch(() => undefined);
      await page.waitForTimeout(3000);
      const disabled = await generateButton.isDisabled().catch(() => true);
      if (!disabled) {
        await generateButton.click({ force: true }).catch(async () => {
          await generateButton.evaluate((element) => element.click());
        });
        await page.waitForTimeout(10000);
        await captureSnapshot(runtime, page, "06-after-pagamento-gerar");
        return;
      }
      runtime.notes.push("Pagamento a vista modal kept Gerar button disabled after pesquisar");
    }
  }

  const pagePrintButton = page.getByRole("button", { name: /Imprimir/i }).last();
  if (await pagePrintButton.count()) {
    await pagePrintButton.click({ force: true }).catch(async () => {
      await pagePrintButton.evaluate((element) => element.click());
    });
    await page.waitForTimeout(10000);
    await captureSnapshot(runtime, page, "06-after-page-print");
    return;
  }

  runtime.notes.push("Print screen/button not found after clicking debt printer icon");
}

async function captureSnapshot(runtime, page, label) {
  const safeLabel = sanitizeFileName(label);
  const screenshotPath = path.join(runtime.runPaths.screenshotsDir, `${safeLabel}.png`);
  const htmlPath = path.join(runtime.runPaths.htmlDir, `${safeLabel}.html`);
  await page.screenshot({ path: screenshotPath, fullPage: true }).catch(() => undefined);
  const html = await page.content().catch(() => "");
  if (html) {
    await fsp.writeFile(htmlPath, html, "utf8");
  }
}

async function persistRawResponse(runtime, url, contentType, bodyBuffer, maskedBody) {
  const baseName = sanitizeFileName(url.split("/").slice(-1)[0] || "response");
  const suffix = runtime.network.responses.length;
  const ext = inferRawExtension(contentType, maskedBody);
  const targetPath = path.join(runtime.runPaths.rawDir, `${baseName}-${suffix}.${ext}`);
  const payload = bodyBuffer && isTextContent(contentType)
    ? typeof maskedBody === "string"
      ? maskedBody
      : JSON.stringify(maskedBody, null, 2)
    : JSON.stringify(maskAny({
      note: "binary body omitted from raw response persistence",
      url,
      contentType
    }), null, 2);
  await fsp.writeFile(targetPath, payload, "utf8");
}

async function persistArtifactCandidate(runtime, artifact) {
  const hash = crypto.createHash("sha256").update(artifact.bodyBuffer).digest("hex");
  const extension = inferArtifactExtension(artifact.kind, artifact.contentType);
  const fileName = `${runtime.captures.artifacts.length + 1}-${sanitizeFileName(artifact.kind)}.${extension}`;
  const targetPath = path.join(runtime.runPaths.rawDir, fileName);
  await fsp.writeFile(targetPath, artifact.bodyBuffer);
  runtime.captures.artifacts.push({
    kind: artifact.kind,
    source: artifact.source,
    sourceEndpoint: artifact.sourceEndpoint,
    contentType: artifact.contentType,
    contentDisposition: artifact.contentDisposition,
    savedPath: normalizeSlashes(targetPath),
    fileSizeBytes: artifact.bodyBuffer.length,
    sha256: hash,
    textPreview: artifact.textPreview,
    notes: artifact.notes
  });
}

function buildEndpointAnalysis(runtime) {
  const staticMap = {
    carregarAtributos: {
      endpoint: "/sig/rest/duamController/carregarAtributos",
      method: "POST",
      purpose: "carregar atributos do fluxo de DUAM",
      required: true,
      requestPayloadShape: {},
      responseType: "json",
      responseSummary: { source: "frontend asset and network capture" },
      requiresCookie: null,
      requiresToken: true,
      requiresSignature: null,
      requiresPaymentDate: false,
      notes: []
    },
    getGerarPixParam: {
      endpoint: "/sig/rest/duamController/getGerarPixParam",
      method: "GET",
      purpose: "consultar habilitacao de PIX",
      required: false,
      requestPayloadShape: {},
      responseType: "json",
      responseSummary: { source: "frontend asset and network capture" },
      requiresCookie: null,
      requiresToken: true,
      requiresSignature: null,
      requiresPaymentDate: false,
      notes: []
    },
    getDataVencimentoDuamParcela: {
      endpoint: "/sig/rest/duamController/getDataVencimentoDuamParcela",
      method: "POST",
      purpose: "resolver data limite de pagamento para um DUAM/parcela",
      required: true,
      requestPayloadShape: { query: { duam: "number|string", parcela: "number|string" } },
      responseType: "json",
      responseSummary: {},
      requiresCookie: null,
      requiresToken: true,
      requiresSignature: null,
      requiresPaymentDate: false,
      notes: []
    },
    isDuamEmDividaAtiva: {
      endpoint: "/sig/rest/duamController/isDuamEmDividaAtiva",
      method: "POST",
      purpose: "validar bloqueio por divida ativa antes da impressao",
      required: true,
      requestPayloadShape: { query: { duam: "number|string", parcela: "number|string" } },
      responseType: "json",
      responseSummary: {},
      requiresCookie: null,
      requiresToken: true,
      requiresSignature: null,
      requiresPaymentDate: false,
      notes: []
    },
    imprimirDuamInformandoData: {
      endpoint: "/sig/rest/duamController/imprimirDuamInformandoData",
      method: "POST",
      purpose: "emitir DUAM individual informando data de pagamento",
      required: true,
      requestPayloadShape: {
        duam: "number|string",
        ccp: "number|string",
        formato: "PDF",
        modulo: "servicosonline",
        data_pagamento: "yyyy-MM-dd",
        parcela: "number|string",
        exibirSegundaVia: "boolean",
        pix: "boolean"
      },
      responseType: inferFinalResponseType(runtime, "imprimirDuamInformandoData"),
      responseSummary: {},
      requiresCookie: null,
      requiresToken: true,
      requiresSignature: null,
      requiresPaymentDate: true,
      notes: []
    },
    imprimirTalaoDivida: {
      endpoint: "/sig/rest/duamController/imprimirTalaoDivida",
      method: "POST",
      purpose: "emitir talao parcelado de DUAM",
      required: false,
      requestPayloadShape: {
        duam: "number|string",
        parcelaInicial: "number|string",
        parcelaFinal: "number|string",
        tipoImpressao: "P"
      },
      responseType: "json",
      responseSummary: {},
      requiresCookie: null,
      requiresToken: true,
      requiresSignature: null,
      requiresPaymentDate: null,
      notes: []
    },
    imprimirTodosDuamsServicoOnline: {
      endpoint: "/sig/rest/duamController/imprimirTodosDuamsServicoOnline",
      method: "POST",
      purpose: "emitir talao geral do contribuinte",
      required: false,
      requestPayloadShape: {
        formato: "PDF",
        modulo: "servicosonline",
        tipo_devedor: "P|I",
        devedor: "number|string",
        data_inicio: "yyyy-MM-dd",
        data_fim: "yyyy-MM-dd",
        data_pagamento: "yyyy-MM-dd",
        pix: "boolean"
      },
      responseType: "json",
      responseSummary: {},
      requiresCookie: null,
      requiresToken: true,
      requiresSignature: null,
      requiresPaymentDate: true,
      notes: ["Nao usar em lote nesta fase"]
    }
  };

  const requests = runtime.network.requests.filter((request) => isRelevantGuideUrl(request.url));
  const responses = runtime.network.responses.filter((response) => isRelevantGuideUrl(response.url));

  for (const request of requests) {
    const key = findEndpointKeyFromUrl(request.url);
    if (!key || !staticMap[key]) {
      continue;
    }
    const response = responses.find((item) => item.requestId === request.id) || null;
    staticMap[key].requestPayloadShape = shapeFromMaskedPayload(request.postDataMasked, request.url, key, runtime);
    staticMap[key].responseType = classifyResponseType(
      response?.contentType || "",
      response?.contentDisposition || "",
      response?.bodyMasked
    );
    staticMap[key].responseSummary = summarizeResponseRecord(response);
    staticMap[key].notes.push("FATO CONFIRMADO: endpoint observado em captura de rede");
  }

  if (runtime.frontendAssets.some((asset) => asset.name.includes("popup-duam-informar-data-pagamento-controller") && asset.extracted.containsPrintCall)) {
    staticMap.imprimirDuamInformandoData.notes.push("FATO CONFIRMADO: controller publico referencia imprimirDuamInformandoData");
  }
  if (runtime.frontendAssets.some((asset) => asset.name.includes("popup-talao-divida-geral-controller") && asset.extracted.containsJasperBranch)) {
    staticMap.imprimirTodosDuamsServicoOnline.notes.push("FATO CONFIRMADO: controller publico contem branch jasper");
  }

  return Object.values(staticMap);
}

function buildResponseAnalysis(runtime) {
  const artifact = pickBestArtifact(runtime);
  const endpoint = artifact?.sourceEndpoint || null;
  const response = {
    finalEmissionEndpoint: endpoint,
    finalEmissionFormat: artifact?.kind || "unknown",
    httpFirstPossible: inferHttpFirstPossible(runtime),
    browserAssistedRequired: inferBrowserAssistedRequired(runtime),
    requiresCookie: inferRequirement(runtime.replayResults, "cookie"),
    requiresToken: inferRequirement(runtime.replayResults, "token"),
    requiresSignature: inferRequirement(runtime.replayResults, "signature"),
    requiresPaymentDate: inferRequiresPaymentDate(runtime),
    pixObserved: runtime.network.requests.some((request) => request.url.includes("getGerarPixParam")),
    activeDebtValidationObserved: runtime.network.requests.some((request) => request.url.includes("isDuamEmDividaAtiva")),
    notes: []
  };

  if (endpoint) {
    response.notes.push("FATO CONFIRMADO: artefato final associado a endpoint capturado");
  } else {
    response.notes.push("LACUNA: endpoint final de emissao ainda nao capturado nesta execucao");
  }

  return response;
}

function buildPaymentDateAnalysis(runtime) {
  const popupSnapshot = runtime.captures.htmlSnapshots.find((entry) => entry.label === "duam-popup")?.snapshot;
  const dueDateRequest = runtime.network.requests.find((request) => request.url.includes("getDataVencimentoDuamParcela"));
  const dueDateResponse = findLatestResponseByUrl(runtime, "getDataVencimentoDuamParcela");
  const acceptedDateSampleMasked = extractMaskedDate(dueDateResponse?.bodyMasked, runtime.browserState.selectedDebt?.vencimento);

  return {
    requiresPaymentDate: inferRequiresPaymentDate(runtime),
    dateFormat: acceptedDateSampleMasked ? "yyyy-MM-dd" : "",
    validationEndpoint: dueDateRequest ? "/sig/rest/duamController/getDataVencimentoDuamParcela" : "",
    acceptedDateSampleMasked,
    rejectedCases: popupSnapshot?.bodyPreview?.includes("Não é permitido")
      ? ["LACUNA: regra de rejeicao observada apenas no controller publico; sem caso rejeitado executado"]
      : []
  };
}

function buildPixAnalysis(runtime) {
  const endpointObserved = runtime.network.requests.some((request) => request.url.includes("getGerarPixParam"))
    || runtime.frontendAssets.some((asset) => Boolean(asset.extracted.containsPixCall));

  return {
    endpointObserved,
    pixEnabled: endpointObserved ? true : null,
    parameterScope: runtime.network.requests.some((request) => request.url.includes("imprimirDuamInformandoData"))
      ? "per-duam"
      : (endpointObserved ? "global-or-per-duam" : "unknown"),
    hasQrCode: null,
    embeddedInGuide: null,
    mandatory: null,
    notes: endpointObserved
      ? ["FATO CONFIRMADO: frontend publico consulta getGerarPixParam"]
      : ["LACUNA: nenhuma chamada getGerarPixParam observada nesta execucao"]
  };
}

async function buildArtifactAnalysis(runtime) {
  const artifact = pickBestArtifact(runtime);
  if (!artifact) {
    return {
      foundPdf: false,
      foundHtml: false,
      foundBlob: false,
      foundJasper: false,
      contentType: "",
      contentDisposition: "",
      sourceEndpoint: "",
      savedPath: "",
      fileSizeBytes: 0,
      sha256: "",
      notes: ["LACUNA: nenhum artefato final capturado"]
    };
  }

  if (artifact.kind === "pdf") {
    await copyIfNeeded(artifact.savedPath, runtime.runPaths.pdfSamplePath);
  } else if (artifact.kind === "html" || artifact.kind === "jasper") {
    await copyIfNeeded(artifact.savedPath, runtime.runPaths.htmlSamplePath);
  } else if (artifact.kind === "blob") {
    await copyIfNeeded(artifact.savedPath, runtime.runPaths.rawOutputPath);
  }

  return {
    foundPdf: artifact.kind === "pdf",
    foundHtml: artifact.kind === "html",
    foundBlob: artifact.kind === "blob",
    foundJasper: artifact.kind === "jasper",
    contentType: artifact.contentType,
    contentDisposition: artifact.contentDisposition,
    sourceEndpoint: artifact.sourceEndpoint,
    savedPath: artifact.kind === "pdf"
      ? normalizeSlashes(runtime.runPaths.pdfSamplePath)
      : artifact.kind === "html" || artifact.kind === "jasper"
        ? normalizeSlashes(runtime.runPaths.htmlSamplePath)
        : artifact.kind === "blob"
          ? normalizeSlashes(runtime.runPaths.rawOutputPath)
          : artifact.savedPath,
    fileSizeBytes: artifact.fileSizeBytes,
    sha256: artifact.sha256,
    notes: artifact.notes || []
  };
}

function buildGuideOutputMetadata(runtime) {
  const artifact = pickBestArtifact(runtime);
  return {
    type: artifact?.kind || "unknown",
    filePath: runtime.artifactAnalysis?.savedPath || "",
    sourceEndpoint: artifact?.sourceEndpoint || "",
    browserAssisted: inferBrowserAssistedRequired(runtime),
    metadata: maskAny({
      taxpayer: runtime.browserState.selectedTaxpayer,
      debt: runtime.browserState.selectedDebt,
      downloads: runtime.captures.downloads
    })
  };
}

function buildRequestSequence(runtime) {
  const requests = [...runtime.network.requests]
    .filter((request) => isRelevantGuideUrl(request.url))
    .sort((left, right) => new Date(left.startedAt).getTime() - new Date(right.startedAt).getTime());

  return requests.map((request, index) => {
    const response = runtime.network.responses.find((item) => item.requestId === request.id) || null;
    return {
      order: index + 1,
      endpoint: request.url,
      method: request.method,
      purpose: findEndpointKeyFromUrl(request.url) || "unknown",
      requestHeadersMasked: request.headers,
      requestPayloadMasked: request.postDataMasked,
      responseType: classifyResponseType(
        response?.contentType || "",
        response?.contentDisposition || "",
        response?.bodyMasked
      ),
      responseStatus: response?.status || null,
      responsePayloadMasked: response?.bodyMasked || null,
      notes: buildSequenceNotes(request.url, response)
    };
  });
}

function buildHeaderSamples(runtime) {
  const samples = {};
  for (const request of runtime.network.requests) {
    if (!isRelevantGuideUrl(request.url)) {
      continue;
    }
    const key = findEndpointKeyFromUrl(request.url) || sanitizeFileName(request.url);
    if (!samples[key]) {
      samples[key] = request.headers;
    }
  }
  return samples;
}

async function runReplayMatrix(runtime) {
  const cases = [];
  for (const endpointKey of [
    "isDuamEmDividaAtiva",
    "getDataVencimentoDuamParcela",
    "imprimirDuamInformandoData",
    "imprimirTalaoDivida",
    "imprimirTodosDuamsServicoOnline"
  ]) {
    const request = findLatestRequestByEndpoint(runtime, endpointKey);
    if (!request) {
      continue;
    }

    const headers = runtime.network.requestHeaders.get(request.id) || {};
    const body = runtime.network.requestBodies.get(request.id) || null;
    const cookieHeader = buildCookieHeader(runtime.browserState.cookies);
    const token = extractToken(runtime);
    const originalTimestamp = headers["x-timestamp"] || String(Date.now());
    const originalSignature = headers["x-request-signature"];

    const caseDefinitions = [
      {
        test: "A_REPLAY_IDENTICO_COM_COOKIE_TOKEN_ASSINATURA",
        headers: {
          ...headers,
          cookie: cookieHeader,
          ...(token ? { "x-auth-token": token } : {})
        },
        body
      },
      {
        test: "B_SEM_COOKIE_COM_TOKEN",
        headers: {
          ...headers,
          ...(token ? { "x-auth-token": token } : {})
        },
        body
      },
      {
        test: "C_COM_COOKIE_SEM_ASSINATURA",
        headers: omitKeys({
          ...headers,
          cookie: cookieHeader,
          ...(token ? { "x-auth-token": token } : {})
        }, ["x-request-signature"]),
        body
      },
      {
        test: "D_COM_COOKIE_SEM_TOKEN",
        headers: omitKeys({
          ...headers,
          cookie: cookieHeader
        }, ["x-auth-token"]),
        body
      },
      {
        test: "E_NOVO_TIMESTAMP_ASSINATURA_ANTIGA",
        headers: {
          ...headers,
          cookie: cookieHeader,
          ...(token ? { "x-auth-token": token } : {}),
          "x-timestamp": String(Date.now()),
          ...(originalSignature ? { "x-request-signature": originalSignature } : {})
        },
        body
      }
    ];

    if (endpointKey === "imprimirDuamInformandoData") {
      caseDefinitions.push({
        test: "F_NOVA_DATA_PAGAMENTO_SE_APLICAVEL",
        headers: {
          ...headers,
          cookie: cookieHeader,
          ...(token ? { "x-auth-token": token } : {}),
          "x-timestamp": originalTimestamp,
          ...(originalSignature ? { "x-request-signature": originalSignature } : {})
        },
        body: mutatePaymentDate(body, runtime)
      });
    }

    for (const definition of caseDefinitions) {
      cases.push(await executeReplayCase(runtime, request, definition));
    }
  }
  return cases;
}

async function executeReplayCase(runtime, request, definition) {
  const requestInit = {
    method: request.method,
    headers: definition.headers,
    body: request.method === "GET" ? undefined : definition.body
  };

  try {
    const response = await fetch(request.url, requestInit);
    const contentType = response.headers.get("content-type") || "";
    const contentDisposition = response.headers.get("content-disposition") || "";
    const buffer = await response.arrayBuffer();
    const bodyBuffer = Buffer.from(buffer);
    return {
      test: definition.test,
      endpoint: request.url,
      method: request.method,
      status: response.status,
      ok: response.ok,
      responseType: classifyResponseType(contentType, contentDisposition, maybeDecodeText(bodyBuffer, contentType)),
      contentType,
      contentDisposition,
      responseSummary: summarizeText(maybeDecodeText(bodyBuffer, contentType)),
      requiresCookieInference: inferCookieRequirementFromCase(definition.test, response.status),
      requiresTokenInference: inferTokenRequirementFromCase(definition.test, response.status),
      requiresSignatureInference: inferSignatureRequirementFromCase(definition.test, response.status),
      notes: []
    };
  } catch (error) {
    return {
      test: definition.test,
      endpoint: request.url,
      method: request.method,
      status: 0,
      ok: false,
      responseType: "unknown",
      contentType: "",
      contentDisposition: "",
      responseSummary: error instanceof Error ? error.message : String(error),
      requiresCookieInference: null,
      requiresTokenInference: null,
      requiresSignatureInference: null,
      notes: ["Network error during replay"]
    };
  }
}

function inferStatus(runtime) {
  if (!runtime.browserState.selectedDebt) {
    return "PARTIAL_NO_DEBT_CAPTURED";
  }
  if (runtime.artifactAnalysis.foundPdf || runtime.artifactAnalysis.foundHtml || runtime.artifactAnalysis.foundBlob || runtime.artifactAnalysis.foundJasper) {
    return "SUCCESS_ARTIFACT_CAPTURED";
  }
  if (runtime.network.requests.some((request) => request.url.includes("imprimirDuamInformandoData"))) {
    return "PARTIAL_FINAL_REQUEST_CAPTURED";
  }
  return "PARTIAL_FLOW_ONLY";
}

async function writeAllArtifacts(runtime) {
  await saveJson(runtime.runPaths.metadataPath, {
    phase: "FASE_3B_APARECIDA_DUAM_PDF",
    status: runtime.status,
    startedAt: runtime.startedAt.toISOString(),
    finishedAt: runtime.finishedAt ? runtime.finishedAt.toISOString() : null,
    documentMasked: maskDocument(runtime.config.testDocument || ""),
    selectedTaxpayerMasked: maskTaxpayerName(runtime.browserState.selectedTaxpayer),
    selectedDuam: runtime.browserState.selectedDebt?.duam || null,
    notes: runtime.notes,
    candidateEndpoints: CANDIDATE_ENDPOINTS,
    outputDir: normalizeSlashes(runtime.runPaths.baseDir)
  });
  await saveJson(runtime.runPaths.requestSequencePath, runtime.requestSequence);
  await saveJson(runtime.runPaths.endpointsPath, runtime.endpointAnalysis);
  await saveJson(runtime.runPaths.replayResultsPath, runtime.replayResults);
  await saveJson(runtime.runPaths.responseAnalysisPath, {
    ...runtime.responseAnalysis,
    paymentDate: runtime.paymentDateAnalysis,
    pix: runtime.pixAnalysis
  });
  await saveJson(runtime.runPaths.artifactAnalysisPath, runtime.artifactAnalysis);
  await saveJson(runtime.runPaths.guideOutputMetadataPath, runtime.guideOutputMetadata);
  await saveJson(runtime.runPaths.cookiesMaskedPath, runtime.cookiesMasked);
  await saveJson(runtime.runPaths.headerSamplesPath, runtime.headerSamples);
}

function inferFinalResponseType(runtime, endpointKey) {
  const request = findLatestRequestByEndpoint(runtime, endpointKey);
  if (!request) {
    return "unknown";
  }
  const response = runtime.network.responses.find((item) => item.requestId === request.id) || null;
  return classifyResponseType(
    response?.contentType || "",
    response?.contentDisposition || "",
    response?.bodyMasked
  );
}

function summarizeResponseRecord(response) {
  if (!response) {
    return {};
  }
  return {
    status: response.status,
    contentType: response.contentType,
    contentDisposition: response.contentDisposition,
    preview: summarizeText(response.bodyMasked)
  };
}

function shapeFromMaskedPayload(payload, url, key, runtime) {
  if (payload && typeof payload === "object" && !Array.isArray(payload)) {
    return payload;
  }
  if (payload && typeof payload === "string") {
    const parsed = parseMaybeJson(payload);
    if (parsed && typeof parsed === "object") {
      return parsed;
    }
  }

  if (url.includes("getDataVencimentoDuamParcela") || url.includes("isDuamEmDividaAtiva")) {
    return { query: parseQueryParams(url) };
  }

  if (key === "imprimirDuamInformandoData" && runtime.browserState.selectedDebt) {
    return maskAny({
      duam: runtime.browserState.selectedDebt.duam,
      ccp: runtime.browserState.selectedDebt.ccp || runtime.browserState.selectedTaxpayer?.ccp,
      formato: "PDF",
      modulo: "servicosonline",
      data_pagamento: runtime.browserState.selectedDebt.vencimento,
      parcela: runtime.browserState.selectedDebt.parcela,
      exibirSegundaVia: false,
      pix: true
    });
  }

  return {};
}

function buildSequenceNotes(url, response) {
  const notes = [];
  if (url.includes("getDataVencimentoDuamParcela")) {
    notes.push("FATO CONFIRMADO: endpoint de data de pagamento consultado");
  }
  if (url.includes("isDuamEmDividaAtiva")) {
    notes.push("FATO CONFIRMADO: validacao de divida ativa consultada");
  }
  if (url.includes("imprimirDuamInformandoData")) {
    notes.push("FATO CONFIRMADO: tentativa de emissao individual observada");
  }
  if ((response?.contentDisposition || "").toLowerCase().includes("attachment")) {
    notes.push("FATO CONFIRMADO: resposta sugeriu download");
  }
  return notes;
}

function findLatestRequestByEndpoint(runtime, endpointKey) {
  const fragment = endpointKey;
  const matches = runtime.network.requests.filter((request) => request.url.includes(fragment));
  return matches[matches.length - 1] || null;
}

function findLatestResponseByUrl(runtime, fragment) {
  const matches = runtime.network.responses.filter((response) => response.url.includes(fragment));
  return matches[matches.length - 1] || null;
}

function findEndpointKeyFromUrl(url) {
  const known = [
    "carregarAtributos",
    "getGerarPixParam",
    "imprimirDuamInformandoData",
    "imprimirTalaoDivida",
    "imprimirTodosDuamsServicoOnline",
    "getDataVencimentoDuamParcela",
    "isDuamEmDividaAtiva"
  ];
  return known.find((key) => url.includes(key)) || null;
}

function pickBestArtifact(runtime) {
  const priority = ["pdf", "html", "blob", "jasper"];
  for (const kind of priority) {
    const found = runtime.captures.artifacts.find(
      (artifact) => artifact.kind === kind && isFinalGuideArtifact(artifact)
    );
    if (found) {
      return found;
    }
  }
  return null;
}

function classifyResponseType(contentType, contentDisposition, bodyMasked) {
  const type = `${contentType} ${contentDisposition}`.toLowerCase();
  if (type.includes("application/pdf") || type.includes(".pdf")) {
    return "pdf";
  }
  if (type.includes("text/html")) {
    return "html";
  }
  if (type.includes("octet-stream")) {
    return "blob";
  }
  if (bodyMasked && typeof bodyMasked === "string" && /jasper/i.test(bodyMasked)) {
    return "jasper";
  }
  if (contentType.toLowerCase().includes("json")) {
    return "json";
  }
  if (!contentType && !bodyMasked) {
    return "empty";
  }
  return "unknown";
}

function classifyArtifactKind(url, contentType, contentDisposition, bodyText) {
  const lower = `${url} ${contentType} ${contentDisposition}`.toLowerCase();
  if (lower.includes("pdf")) {
    return "pdf";
  }
  if (lower.includes("jasper") || /jasper/i.test(bodyText || "")) {
    return "jasper";
  }
  if ((contentType || "").toLowerCase().includes("html")) {
    return "html";
  }
  return "blob";
}

function isGuideArtifactCandidate(url, contentType, contentDisposition, bodyText) {
  const lower = `${url} ${contentType} ${contentDisposition}`.toLowerCase();
  if (!isAparecidaPortalUrl(url) || isStaticPortalShell(url) || isNonEmissionSupportEndpoint(url)) {
    return false;
  }
  const lowerContentType = (contentType || "").toLowerCase();
  if ((contentType || "").toLowerCase().includes("html")) {
    return /duam|guia|solicitacao|pagamento|boleto|pix|relatorio|notificacao|jasper/i.test(`${url} ${bodyText || ""}`);
  }
  if (lowerContentType.includes("json") && !/imprimir|notificacao|gerarsolicitacao|relatorio/i.test(url)) {
    return false;
  }
  return lower.includes("pdf")
    || lower.includes("duam")
    || lower.includes("jasper")
    || lower.includes("octet-stream")
    || Boolean(bodyText && /duam|guia|solicitacao|pagamento|boleto|pix|relatorio|notificacao|jasper/i.test(bodyText));
}

function shouldPersistRawResponse(url, contentType, contentDisposition) {
  return isRelevantGuideUrl(url)
    || url.includes("pesquisarDebitos")
    || url.includes("pesquisarContribuintes")
    || isBinaryContent(contentType, contentDisposition);
}

function isRelevantGuideUrl(url) {
  return /duamController|solicitacao-pagamento-vista|SolicitacaoPagamentoVista|gerarSolicitacao|pesquisarReceitasDaSolicitacaoDePagamentoAVista|pesquisarItemDuam|notificacao|relatorio|gerarPix/i.test(url);
}

function isAparecidaPortalUrl(url) {
  return /^https:\/\/sigp\.aparecida\.go\.gov\.br\//i.test(url);
}

function isStaticPortalShell(url) {
  return /\/app\.html(?:$|[#?])|\/app\/views\/|\/app\/components\/|\.js(?:$|[?#])|\.css(?:$|[?#])/i.test(url);
}

function isNonEmissionSupportEndpoint(url) {
  return /sigController\/getDadosObrigatorios|loginController\/validarLoginParaModuloPublico|controleDeSessaoExpiradaParaProcessamentosLongos|imovelController\/getDadosRelatorioExtratoDivida|programaLogotipoController\/carregar-imagem-fundo|servicoContribuinteController\/pesquisarDebitos|servicoContribuinteController\/pesquisarContribuintes|servicoContribuinteController\/getInscricoesDoContribuinte|servicoContribuinteController\/atualizaDividaContribuinte/i.test(url);
}

function isFinalGuideArtifact(artifact) {
  if (!artifact || !artifact.sourceEndpoint) {
    return false;
  }
  if (!isAparecidaPortalUrl(artifact.sourceEndpoint)
    || isStaticPortalShell(artifact.sourceEndpoint)
    || isNonEmissionSupportEndpoint(artifact.sourceEndpoint)) {
    return false;
  }
  if (!/imprimir|notificacao|gerarsolicitacao|relatorio/i.test(artifact.sourceEndpoint)) {
    return false;
  }
  if (artifact.kind === "pdf" || artifact.kind === "blob" || artifact.kind === "jasper") {
    return true;
  }
  if (artifact.kind === "html") {
    return /duam|guia|solicitacao|pagamento|boleto|pix|relatorio|notificacao|jasper/i.test(
      `${artifact.sourceEndpoint} ${artifact.textPreview || ""}`
    );
  }
  return false;
}

function isBinaryContent(contentType, contentDisposition) {
  const lower = `${contentType} ${contentDisposition}`.toLowerCase();
  return lower.includes("application/pdf")
    || lower.includes("octet-stream")
    || lower.includes("application/vnd")
    || lower.includes("attachment");
}

function isTextContent(contentType) {
  return !contentType
    || /json|text|html|javascript|xml/i.test(contentType);
}

function inferHttpFirstPossible(runtime) {
  if (!runtime.network.requests.some((request) => request.url.includes("imprimirDuamInformandoData"))) {
    return null;
  }
  const replayOk = runtime.replayResults.some(
    (result) =>
      result.endpoint.includes("imprimirDuamInformandoData")
      && result.test === "A_REPLAY_IDENTICO_COM_COOKIE_TOKEN_ASSINATURA"
      && result.status >= 200
      && result.status < 300
  );
  return replayOk;
}

function inferBrowserAssistedRequired(runtime) {
  const artifact = pickBestArtifact(runtime);
  if (!artifact) {
    return null;
  }
  return artifact.source === "popup" || artifact.source === "download";
}

function inferRequirement(replayResults, type) {
  if (!Array.isArray(replayResults) || replayResults.length === 0) {
    return null;
  }

  if (type === "token") {
    const withoutToken = replayResults.filter((result) => result.test === "D_COM_COOKIE_SEM_TOKEN");
    return withoutToken.some((result) => result.status === 401 || result.status === 403) ? true : null;
  }
  if (type === "cookie") {
    const withoutCookie = replayResults.filter((result) => result.test === "B_SEM_COOKIE_COM_TOKEN");
    return withoutCookie.some((result) => result.status === 401 || result.status === 403) ? true : false;
  }
  if (type === "signature") {
    const withoutSignature = replayResults.filter((result) => result.test === "C_COM_COOKIE_SEM_ASSINATURA");
    return withoutSignature.some((result) => result.status === 401 || result.status === 403 || result.status === 400) ? true : false;
  }
  return null;
}

function inferRequiresPaymentDate(runtime) {
  const staticSignal = runtime.frontendAssets.some(
    (asset) => asset.name.includes("popup-duam-informar-data-pagamento")
  );
  const requestObserved = runtime.network.requests.some((request) => request.url.includes("imprimirDuamInformandoData"));
  return staticSignal || requestObserved ? true : null;
}

function extractMaskedDate(value, fallback) {
  if (typeof value === "string") {
    const match = value.match(/\d{4}-\d{2}-\d{2}/);
    if (match) {
      return match[0];
    }
  }
  if (fallback && typeof fallback === "string" && /\d{4}-\d{2}-\d{2}/.test(fallback)) {
    return fallback;
  }
  return "";
}

function extractToken(runtime) {
  if (runtime.browserState.token) {
    return runtime.browserState.token;
  }

  const requestWithToken = [...runtime.network.requestHeaders.values()]
    .reverse()
    .find((headers) => typeof headers?.["x-auth-token"] === "string");

  if (requestWithToken?.["x-auth-token"]) {
    return requestWithToken["x-auth-token"];
  }

  return null;
}

function buildCookieHeader(cookies) {
  return (cookies || [])
    .map((cookie) => `${cookie.name}=${cookie.value}`)
    .join("; ");
}

function mutatePaymentDate(body, runtime) {
  if (!body) {
    return body;
  }
  try {
    const parsed = JSON.parse(body);
    const nextDate = runtime.paymentDateAnalysis.acceptedDateSampleMasked
      || runtime.browserState.selectedDebt?.vencimento
      || parsed.data_pagamento;
    parsed.data_pagamento = nextDate;
    return JSON.stringify(parsed);
  } catch {
    return body;
  }
}

function inferCookieRequirementFromCase(test, status) {
  if (test === "B_SEM_COOKIE_COM_TOKEN") {
    return status === 401 || status === 403;
  }
  return null;
}

function inferTokenRequirementFromCase(test, status) {
  if (test === "D_COM_COOKIE_SEM_TOKEN") {
    return status === 401 || status === 403;
  }
  return null;
}

function inferSignatureRequirementFromCase(test, status) {
  if (test === "C_COM_COOKIE_SEM_ASSINATURA") {
    return status === 400 || status === 401 || status === 403;
  }
  return null;
}

function maybeDecodeText(buffer, contentType) {
  if (!buffer || !isTextContent(contentType)) {
    return null;
  }
  try {
    return buffer.toString("utf8");
  } catch {
    return null;
  }
}

function inferRawExtension(contentType, body) {
  if ((contentType || "").toLowerCase().includes("html")) {
    return "html";
  }
  if ((contentType || "").toLowerCase().includes("json") || typeof body === "object") {
    return "json";
  }
  return "txt";
}

function inferArtifactExtension(kind, contentType) {
  if (kind === "pdf") {
    return "pdf";
  }
  if (kind === "html" || kind === "jasper") {
    return "html";
  }
  if ((contentType || "").toLowerCase().includes("json")) {
    return "json";
  }
  return "bin";
}

function inferKindFromFileName(fileName) {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".pdf")) {
    return "pdf";
  }
  if (lower.endsWith(".html") || lower.endsWith(".htm")) {
    return "html";
  }
  return "blob";
}

function inferContentTypeFromFileName(fileName) {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".pdf")) {
    return "application/pdf";
  }
  if (lower.endsWith(".html") || lower.endsWith(".htm")) {
    return "text/html";
  }
  return "application/octet-stream";
}

function parseQueryParams(url) {
  try {
    const parsed = new URL(url);
    const result = {};
    parsed.searchParams.forEach((value, key) => {
      result[key] = value;
    });
    return maskAny(result);
  } catch {
    return {};
  }
}

function maskHeaders(headers) {
  const masked = {};
  for (const [key, value] of Object.entries(headers || {})) {
    const lower = key.toLowerCase();
    if (lower === "cookie" || lower === "set-cookie") {
      masked[key] = maskCookieHeader(String(value));
      continue;
    }
    if (lower === "x-auth-token" || lower === "authorization" || lower === "x-request-signature") {
      masked[key] = maskToken(String(value));
      continue;
    }
    masked[key] = maskString(String(value));
  }
  return masked;
}

function maskCookies(cookies) {
  return (cookies || []).map((cookie) => ({
    name: cookie.name,
    value: maskToken(cookie.value),
    domain: cookie.domain,
    path: cookie.path,
    expires: cookie.expires,
    httpOnly: cookie.httpOnly,
    secure: cookie.secure,
    sameSite: cookie.sameSite
  }));
}

function maskAny(value) {
  if (value == null) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => maskAny(item));
  }
  if (typeof value === "object") {
    const result = {};
    for (const [key, entry] of Object.entries(value)) {
      const lower = key.toLowerCase();
      if (lower.includes("token") || lower.includes("signature") || lower.includes("cookie")) {
        result[key] = typeof entry === "string" ? maskToken(entry) : "[masked]";
      } else if (lower === "cpfcnpj" || lower === "cgc" || lower === "documento") {
        result[key] = typeof entry === "string" ? maskDocument(entry) : entry;
      } else {
        result[key] = maskAny(entry);
      }
    }
    return result;
  }
  if (typeof value === "string") {
    return maskString(value);
  }
  return value;
}

function maskMaybeJsonOrText(value) {
  if (value == null) {
    return null;
  }
  if (typeof value !== "string") {
    return maskAny(value);
  }
  try {
    return maskAny(JSON.parse(value));
  } catch {
    return maskString(value);
  }
}

function parseMaybeJson(value) {
  if (value == null) {
    return null;
  }
  if (typeof value !== "string") {
    return value;
  }
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function maskDocument(value) {
  const digits = String(value || "").replace(/\D/g, "");
  if (digits.length === 14) {
    return `${digits.slice(0, 2)}.***.***/****-${digits.slice(-2)}`;
  }
  if (digits.length === 11) {
    return `${digits.slice(0, 3)}.***.***-${digits.slice(-2)}`;
  }
  return value ? "[masked-document]" : "";
}

function maskTaxpayerName(value) {
  if (!value) {
    return null;
  }
  const name = typeof value === "string"
    ? value
    : typeof value.nome === "string"
      ? value.nome
      : typeof value.rowText === "string"
        ? value.rowText
        : null;
  return name ? name.replace(/[A-Za-z0-9]/g, (char, index) => (index < 3 ? char : "*")) : null;
}

function maskString(value) {
  if (!value) {
    return value;
  }
  let masked = value.replace(/\b\d{14}\b/g, (match) => maskDocument(match));
  masked = masked.replace(/\b\d{11}\b/g, (match) => maskDocument(match));
  masked = masked.replace(/([A-Za-z0-9+/_=-]{24,})/g, (match) => maskLongSecret(match));
  return masked;
}

function maskToken(value) {
  if (!value) {
    return "";
  }
  if (value.length <= 8) {
    return "***";
  }
  return `${value.slice(0, 4)}***${value.slice(-4)}`;
}

function maskLongSecret(value) {
  if (value.length < 24) {
    return value;
  }
  return `${value.slice(0, 4)}***${value.slice(-4)}`;
}

function maskCookieHeader(value) {
  return value
    .split(";")
    .map((part) => {
      const [name, rawValue] = part.split("=");
      return rawValue == null ? name.trim() : `${name.trim()}=${maskToken(rawValue.trim())}`;
    })
    .join("; ");
}

function omitKeys(value, keys) {
  const result = { ...(value || {}) };
  for (const key of keys) {
    delete result[key];
  }
  return result;
}

function summarizeText(value) {
  if (value == null) {
    return null;
  }
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.replace(/\s+/g, " ").trim().slice(0, 400);
}

function formatDate(value) {
  const year = value.getFullYear();
  const month = String(value.getMonth() + 1).padStart(2, "0");
  const day = String(value.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function formatTime(value) {
  const hours = String(value.getHours()).padStart(2, "0");
  const minutes = String(value.getMinutes()).padStart(2, "0");
  const seconds = String(value.getSeconds()).padStart(2, "0");
  return `${hours}${minutes}${seconds}`;
}

function formatDateForUi(value) {
  if (!value) {
    return "";
  }
  const date = new Date(value);
  if (!Number.isNaN(date.getTime())) {
    const day = String(date.getDate()).padStart(2, "0");
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const year = String(date.getFullYear()).padStart(4, "0");
    return `${day}/${month}/${year}`;
  }
  const match = String(value).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (match) {
    return `${match[3]}/${match[2]}/${match[1]}`;
  }
  return String(value);
}

function parseBoolean(value, fallback) {
  if (value == null || value === "") {
    return fallback;
  }
  return ["1", "true", "yes", "on"].includes(String(value).trim().toLowerCase());
}

async function safeAllHeaders(response) {
  try {
    return await response.allHeaders();
  } catch {
    return response.headers();
  }
}

async function safeStat(filePath) {
  try {
    return await fsp.stat(filePath);
  } catch {
    return null;
  }
}

async function copyIfNeeded(fromPath, toPath) {
  if (!fromPath || !toPath) {
    return;
  }
  if (path.resolve(fromPath) === path.resolve(toPath)) {
    return;
  }
  await fsp.copyFile(fromPath, toPath);
}

async function saveJson(filePath, value) {
  await fsp.writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function sanitizeFileName(value) {
  return String(value || "file").replace(/[^a-zA-Z0-9._-]+/g, "-");
}

function normalizeSlashes(value) {
  return value.replace(/\\/g, "/");
}

function resolveBrowserExecutablePath() {
  const candidates = [
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe"
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  return undefined;
}

function loadDotEnv(filePath) {
  if (!fs.existsSync(filePath)) {
    return;
  }
  const content = fs.readFileSync(filePath, "utf8");
  for (const line of content.split(/\r?\n/)) {
    if (!line || /^\s*#/.test(line) || !line.includes("=")) {
      continue;
    }
    const [rawKey, ...rest] = line.split("=");
    const key = rawKey.trim();
    if (!key || Object.prototype.hasOwnProperty.call(process.env, key)) {
      continue;
    }
    const rawValue = rest.join("=");
    process.env[key] = rawValue.replace(/^['"]|['"]$/g, "").trim();
  }
}

main().catch((error) => {
  console.error(`[aparecida-duam-pdf-discovery] ${error instanceof Error ? error.stack || error.message : error}`);
  process.exitCode = 1;
});
