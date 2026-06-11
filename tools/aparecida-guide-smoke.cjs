#!/usr/bin/env node

const fs = require("node:fs");
const path = require("node:path");

const {
  AparecidaDebtMapper,
  AparecidaDebtService,
  AparecidaGuideMapper,
  AparecidaGuideService,
  AparecidaHttpClient,
  AparecidaSessionService,
  AparecidaSignatureService,
  AparecidaTaxpayerService
} = require("../providers/aparecida/dist/index.js");

async function main() {
  ensureEnabled();

  const document = requiredEnv("APARECIDA_TEST_DOCUMENT");
  const duam = Number(requiredEnv("APARECIDA_TEST_DUAM"));
  const parcela = Number(process.env.APARECIDA_TEST_PARCELA || "0");
  const headless = resolveBooleanEnv("APARECIDA_GUIDE_HEADLESS", false);

  if (!Number.isFinite(duam)) {
    throw new Error("APARECIDA_TEST_DUAM must be numeric");
  }

  if (!Number.isFinite(parcela)) {
    throw new Error("APARECIDA_TEST_PARCELA must be numeric");
  }

  if (String(process.env.APARECIDA_GUIDE_SINGLE_DUAM_ONLY || "").trim().toLowerCase() !== "true") {
    throw new Error("APARECIDA_GUIDE_SINGLE_DUAM_ONLY must be true for this smoke");
  }

  const service = createGuideService();
  const guideMapper = new AparecidaGuideMapper();
  const maskedDocument = guideMapper.maskDocument(document);
  const storagePreview = guideMapper.resolveStoragePaths(document, duam);

  const summary = {
    status: "STARTED",
    documentMasked: maskedDocument,
    duam,
    parcela,
    paymentDate: null,
    format: null,
    popupOpened: false,
    printButtonClicked: false,
    imprimirDuamCaptured: false,
    jasperservletCaptured: false,
    pdfSaved: false,
    pdfHeader: null,
    htmlSaved: false,
    jasperUrl: null,
    pixEnabled: null,
    linkPixPresent: false,
    qrCodePixPresent: false,
    storagePath: storagePreview.rootDir,
    files: [],
    failureCause: null,
    errorStage: null
  };

  try {
    const result = await service.generateGuide({
      document,
      duam,
      parcela,
      headless
    });

    const storagePath = result.pdfPath
      ? path.dirname(result.pdfPath)
      : result.htmlPath
        ? path.dirname(result.htmlPath)
        : storagePreview.rootDir;

    summary.status = "SUCCESS";
    summary.paymentDate = result.paymentDate;
    summary.format = result.format;
    summary.popupOpened = Boolean(result.metadata?.capture?.popupOpened);
    summary.printButtonClicked = Boolean(result.metadata?.capture?.printButtonClicked);
    summary.imprimirDuamCaptured = Boolean(result.metadata?.capture?.imprimirDuamCaptured);
    summary.jasperservletCaptured = Boolean(result.metadata?.capture?.jasperservletCaptured);
    summary.pdfHeader = result.pdfPath && fs.existsSync(result.pdfPath)
      ? fs.readFileSync(result.pdfPath).subarray(0, 4).toString("utf8")
      : null;
    summary.pdfSaved = Boolean(result.pdfPath && fs.existsSync(result.pdfPath) && summary.pdfHeader === "%PDF");
    summary.htmlSaved = Boolean(
      (result.htmlPath && fs.existsSync(result.htmlPath))
      || fs.existsSync(path.join(storagePath, "jasper-response.html"))
    );
    summary.jasperUrl = result.jasperUrl || null;
    summary.pixEnabled = result.pix?.enabled === true;
    summary.linkPixPresent = Boolean(result.pix?.linkPix);
    summary.qrCodePixPresent = Boolean(result.pix?.qrcodPix);
    summary.storagePath = storagePath;
    summary.files = safeListFiles(storagePath);

    printSummary(summary);
  } catch (error) {
    const storagePath = storagePreview.rootDir;
    summary.status = "FAILED";
    summary.failureCause = error instanceof Error ? error.message : String(error);
    summary.files = fs.existsSync(storagePath) ? safeListFiles(storagePath) : [];
    hydrateFailureState(summary, storagePath);
    summary.errorStage = classifyFailure(summary);
    printSummary(summary);
    process.exitCode = 1;
  }
}

function createGuideService() {
  const sessionService = new AparecidaSessionService();
  const signatureService = new AparecidaSignatureService();
  const httpClient = new AparecidaHttpClient(sessionService, signatureService);
  const taxpayerService = new AparecidaTaxpayerService(httpClient);
  const debtService = new AparecidaDebtService(httpClient);
  const debtMapper = new AparecidaDebtMapper();
  const guideMapper = new AparecidaGuideMapper();

  return new AparecidaGuideService(
    sessionService,
    taxpayerService,
    debtService,
    debtMapper,
    guideMapper
  );
}

function ensureEnabled() {
  if (String(process.env.APARECIDA_GUIDE_SMOKE_ENABLED || "").trim().toLowerCase() !== "true") {
    throw new Error("APARECIDA_GUIDE_SMOKE_ENABLED must be true");
  }
}

function requiredEnv(name) {
  const value = process.env[name];
  if (!value || !String(value).trim()) {
    throw new Error(`${name} is required`);
  }
  return String(value).trim();
}

function resolveBooleanEnv(name, defaultValue) {
  const value = process.env[name];
  if (value == null || String(value).trim() === "") {
    return defaultValue;
  }

  return String(value).trim().toLowerCase() === "true";
}

function safeListFiles(rootDir) {
  const output = [];

  walk(rootDir, rootDir, output);
  return output.sort();
}

function walk(rootDir, currentDir, output) {
  const entries = fs.readdirSync(currentDir, { withFileTypes: true });

  for (const entry of entries) {
    const fullPath = path.join(currentDir, entry.name);
    const relativePath = path.relative(rootDir, fullPath) || entry.name;
    if (entry.isDirectory()) {
      output.push(`${relativePath}${path.sep}`);
      walk(rootDir, fullPath, output);
      continue;
    }

    output.push(relativePath);
  }
}

function printSummary(summary) {
  console.log(`Status: ${summary.status}`);
  console.log(`Documento mascarado: ${summary.documentMasked}`);
  console.log(`DUAM: ${summary.duam}`);
  console.log(`Parcela: ${summary.parcela}`);
  console.log(`Payment date: ${summary.paymentDate ?? ""}`);
  console.log(`Popup aberto: ${summary.popupOpened}`);
  console.log(`Botão Imprimir clicado: ${summary.printButtonClicked}`);
  console.log(`imprimirDuamInformandoData capturado: ${summary.imprimirDuamCaptured}`);
  console.log(`jasperservlet capturado: ${summary.jasperservletCaptured}`);
  console.log(`Format: ${summary.format ?? ""}`);
  console.log(`PDF salvo: ${summary.pdfSaved}`);
  console.log(`PDF header: ${summary.pdfHeader ?? ""}`);
  console.log(`HTML salvo: ${summary.htmlSaved}`);
  console.log(`Jasper URL: ${summary.jasperUrl ?? ""}`);
  console.log(`PIX enabled: ${summary.pixEnabled ?? ""}`);
  console.log(`LinkPix presente: ${summary.linkPixPresent}`);
  console.log(`QRCodePix presente: ${summary.qrCodePixPresent}`);
  console.log(`Storage path: ${summary.storagePath}`);
  console.log("Arquivos salvos:");
  for (const file of summary.files) {
    console.log(`- ${file}`);
  }

  if (summary.errorStage) {
    console.log(`Erro: ${summary.errorStage}`);
  }

  if (summary.failureCause) {
    console.log(`Causa raiz: ${summary.failureCause}`);
  }
}

function hydrateFailureState(summary, storagePath) {
  const popupScreenshot = path.join(storagePath, "screenshots", "04-popup-duam-open.png");
  const afterPrintScreenshot = path.join(storagePath, "screenshots", "05-after-print-attempt.png");
  const duamResponsePath = path.join(storagePath, "duam-response.json");
  const jasperHtmlPath = path.join(storagePath, "jasper-response.html");
  const pdfPath = path.join(storagePath, "duam.pdf");
  const guideResultPath = path.join(storagePath, "guide-result.json");
  const metadataPath = path.join(storagePath, "metadata.json");

  summary.popupOpened = fs.existsSync(popupScreenshot);
  summary.printButtonClicked = fs.existsSync(afterPrintScreenshot);
  summary.imprimirDuamCaptured = fs.existsSync(duamResponsePath) && safeReadJson(duamResponsePath) != null;
  summary.jasperservletCaptured = fs.existsSync(jasperHtmlPath) || fs.existsSync(pdfPath);
  summary.pdfHeader = fs.existsSync(pdfPath)
    ? fs.readFileSync(pdfPath).subarray(0, 4).toString("utf8")
    : null;
  summary.pdfSaved = fs.existsSync(pdfPath) && summary.pdfHeader === "%PDF";
  summary.htmlSaved = fs.existsSync(jasperHtmlPath);

  const guideResult = safeReadJson(guideResultPath);
  const metadata = safeReadJson(metadataPath);

  if (guideResult) {
    summary.paymentDate = guideResult.paymentDate ?? summary.paymentDate;
    summary.format = guideResult.format ?? summary.format;
    summary.jasperUrl = guideResult.jasperUrl ?? summary.jasperUrl;
    summary.pixEnabled = guideResult.pix?.enabled ?? summary.pixEnabled;
    summary.linkPixPresent = Boolean(guideResult.pix?.linkPix);
    summary.qrCodePixPresent = Boolean(guideResult.pix?.qrcodPix);
    summary.popupOpened = Boolean(guideResult.metadata?.capture?.popupOpened ?? summary.popupOpened);
    summary.printButtonClicked = Boolean(guideResult.metadata?.capture?.printButtonClicked ?? summary.printButtonClicked);
    summary.imprimirDuamCaptured = Boolean(guideResult.metadata?.capture?.imprimirDuamCaptured ?? summary.imprimirDuamCaptured);
    summary.jasperservletCaptured = Boolean(guideResult.metadata?.capture?.jasperservletCaptured ?? summary.jasperservletCaptured);
  }

  if (!summary.jasperUrl && metadata?.jasperUrl) {
    summary.jasperUrl = metadata.jasperUrl;
  }
}

function classifyFailure(summary) {
  if (!summary.popupOpened || !summary.printButtonClicked) {
    return "falhou antes do clique em Imprimir";
  }

  if (summary.printButtonClicked && !summary.imprimirDuamCaptured && !summary.jasperservletCaptured) {
    return "falhou depois do clique em Imprimir";
  }

  if (!summary.jasperservletCaptured) {
    return "falhou ao capturar jasperservlet";
  }

  if (!summary.pdfSaved && !summary.htmlSaved) {
    return "falhou ao salvar PDF/HTML";
  }

  return "falhou depois do clique em Imprimir";
}

function safeReadJson(filePath) {
  if (!fs.existsSync(filePath)) {
    return null;
  }

  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

main().catch((error) => {
  console.error(`Status: FAILED`);
  console.error(`Causa raiz: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
