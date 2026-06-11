const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const {
  AparecidaGuideMapper,
  AparecidaGuideService
} = require("../dist/index.js");

test("AparecidaGuideService resolves ISO payment date from due date", () => {
  const service = new AparecidaGuideService({}, {}, {}, {}, new AparecidaGuideMapper());
  assert.equal(service.resolvePaymentDate(undefined, "2026-02-27"), "2026-02-27");
  assert.equal(service.resolvePaymentDate("27/02/2026", "2026-02-28"), "2026-02-27");
});

test("AparecidaGuideService rejects missing payment date", () => {
  const service = new AparecidaGuideService({}, {}, {}, {}, new AparecidaGuideMapper());
  assert.throws(() => service.resolvePaymentDate(undefined, undefined), /no due date/);
});

test("AparecidaGuideService persists guide artifacts without PDF", async () => {
  const service = new AparecidaGuideService({}, {}, {}, {}, new AparecidaGuideMapper());
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "aparecida-guide-"));
  const storagePaths = {
    rootDir: tempRoot,
    screenshotsDir: path.join(tempRoot, "screenshots"),
    metadataPath: path.join(tempRoot, "metadata.json"),
    guideResultPath: path.join(tempRoot, "guide-result.json"),
    duamResponsePath: path.join(tempRoot, "duam-response.json"),
    jasperHtmlPath: path.join(tempRoot, "jasper-response.html"),
    pdfPath: path.join(tempRoot, "duam.pdf")
  };

  fs.mkdirSync(storagePaths.screenshotsDir, { recursive: true });

  await service.persistArtifacts(storagePaths, {
    input: {
      document: "54067594000187",
      duam: 45282371
    },
    selection: {
      documentMasked: "54.***.***/****-87",
      documentPathToken: "54.xxx.xxx_xxxx-87",
      selectedTaxpayer: {
        nome: "LFS",
        ccp: 14484392,
        inscricao: "3110122302",
        endereco: "RUA GERVASIO",
        formato: "jasper",
        nomeRelatorioOriginal: "divida_aparecida",
        documentMasked: "54.***.***/****-87"
      },
      selectedDebt: {
        municipalKey: "45282371",
        amount: 276.53,
        dueDate: "2026-02-27",
        installment: 0,
        description: "TL/ASAN | Unica",
        type: "TL/ASAN",
        year: 2026
      }
    },
    paymentDate: "2026-02-27",
    result: {
      providerCode: "aparecida",
      mode: "browser-assisted",
      duam: 45282371,
      parcela: 0,
      paymentDate: "2026-02-27",
      format: "html",
      htmlPath: storagePaths.jasperHtmlPath,
      jasperUrl: "https://sigp.aparecida.go.gov.br/sig/jasperservlet?timestamp=123",
      pix: { enabled: true },
      metadata: {}
    },
    duamResponse: {
      extensao: "jasper"
    },
    capture: {
      jasperHtml: "<html>viewer</html>",
      jasperUrl: "https://sigp.aparecida.go.gov.br/sig/jasperservlet?timestamp=123"
    }
  });

  assert.equal(fs.existsSync(storagePaths.metadataPath), true);
  assert.equal(fs.existsSync(storagePaths.guideResultPath), true);
  assert.equal(fs.existsSync(storagePaths.duamResponsePath), true);
  assert.equal(fs.existsSync(storagePaths.jasperHtmlPath), true);
  assert.equal(fs.existsSync(storagePaths.pdfPath), false);
});

test("AparecidaGuideService does not save HTML wrapper as duam.pdf", async () => {
  const guideMapper = new AparecidaGuideMapper();
  const service = new AparecidaGuideService({}, {}, {}, {}, guideMapper);
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "aparecida-guide-html-wrapper-"));
  const storagePaths = {
    rootDir: tempRoot,
    screenshotsDir: path.join(tempRoot, "screenshots"),
    metadataPath: path.join(tempRoot, "metadata.json"),
    guideResultPath: path.join(tempRoot, "guide-result.json"),
    duamResponsePath: path.join(tempRoot, "duam-response.json"),
    jasperHtmlPath: path.join(tempRoot, "jasper-response.html"),
    pdfPath: path.join(tempRoot, "duam.pdf")
  };

  fs.mkdirSync(storagePaths.screenshotsDir, { recursive: true });

  await service.persistArtifacts(storagePaths, {
    input: {
      document: "54067594000187",
      duam: 45282371
    },
    selection: {
      documentMasked: "54.***.***/****-87",
      documentPathToken: "54.xxx.xxx_xxxx-87",
      selectedTaxpayer: {
        nome: "LFS",
        ccp: 14484392,
        inscricao: "3110122302",
        endereco: "RUA GERVASIO",
        formato: "jasper",
        nomeRelatorioOriginal: "divida_aparecida",
        documentMasked: "54.***.***/****-87"
      },
      selectedDebt: {
        municipalKey: "45282371",
        amount: 276.53,
        dueDate: "2026-02-27",
        installment: 0,
        description: "TL/ASAN | Unica",
        type: "TL/ASAN",
        year: 2026
      }
    },
    paymentDate: "2026-02-27",
    result: {
      providerCode: "aparecida",
      mode: "browser-assisted",
      duam: 45282371,
      parcela: 0,
      paymentDate: "2026-02-27",
      format: "html",
      htmlPath: storagePaths.jasperHtmlPath,
      jasperUrl: "https://sigp.aparecida.go.gov.br/sig/jasperservlet?timestamp=123",
      pix: { enabled: true },
      metadata: {}
    },
    duamResponse: {
      extensao: "jasper"
    },
    capture: {
      pdfBuffer: Buffer.from('<!doctype html><html><body>viewer</body></html>'),
      jasperUrl: "https://sigp.aparecida.go.gov.br/sig/jasperservlet?timestamp=123"
    }
  });

  assert.equal(fs.existsSync(storagePaths.pdfPath), false);
  assert.equal(fs.existsSync(storagePaths.jasperHtmlPath), true);
  assert.match(fs.readFileSync(storagePaths.jasperHtmlPath, "utf8"), /<!doctype html>/i);
});

test("AparecidaGuideService smoke is env-protected", { skip: process.env.APARECIDA_GUIDE_SMOKE_ENABLED === "true" ? undefined : "smoke disabled" }, async () => {
  assert.ok(process.env.APARECIDA_TEST_DOCUMENT, "APARECIDA_TEST_DOCUMENT is required");
  assert.ok(process.env.APARECIDA_TEST_DUAM, "APARECIDA_TEST_DUAM is required");
});
