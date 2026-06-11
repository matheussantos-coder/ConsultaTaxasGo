const test = require("node:test");
const assert = require("node:assert/strict");

const fixture = require("./fixtures/imprimir-duam-response.fixture.json");
const realDebtsFixture = require("./fixtures/real-debts.fixture.json");
const {
  AparecidaGuideMapper
} = require("../dist/index.js");

function createSelection() {
  return {
    documentMasked: realDebtsFixture.documentMasked,
    documentPathToken: "54.xxx.xxx_xxxx-87",
    selectedTaxpayer: {
      nome: realDebtsFixture.taxpayer.nome,
      ccp: realDebtsFixture.taxpayer.ccp,
      inscricao: realDebtsFixture.taxpayer.inscricao,
      endereco: realDebtsFixture.taxpayer.endereco,
      formato: "jasper",
      nomeRelatorioOriginal: "divida_aparecida",
      documentMasked: realDebtsFixture.documentMasked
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
  };
}

test("AparecidaGuideMapper maps imprimirDuamInformandoData fixture", () => {
  const mapper = new AparecidaGuideMapper();
  const result = mapper.mapDuamResponse(fixture);

  assert.equal(result.extensao, "jasper");
  assert.equal(result.formato, "PDF");
  assert.equal(result.nomeDoRelatorio, "duamiptu");
  assert.equal(result.duam.duam, 45282371);
});

test("AparecidaGuideMapper validates real PDF header", () => {
  const mapper = new AparecidaGuideMapper();

  assert.equal(mapper.isPdfBuffer(Buffer.from("%PDF-1.7")), true);
  assert.equal(mapper.isPdfBuffer(Buffer.from("<!doctype html><html></html>")), false);
});

test("AparecidaGuideMapper extracts PIX metadata", () => {
  const mapper = new AparecidaGuideMapper();
  const pix = mapper.extractPix(fixture);

  assert.deepEqual(pix, {
    enabled: true,
    linkPix: fixture.linkPix,
    qrcodPix: fixture.qrcodPix
  });
});

test("AparecidaGuideMapper builds metadata for saved PDF", () => {
  const mapper = new AparecidaGuideMapper();
  const selection = createSelection();
  const storagePaths = mapper.resolveStoragePaths("54067594000187", 45282371, new Date("2026-06-02T10:00:00.000Z"));
  const metadata = mapper.buildMetadata(
    selection,
    fixture,
    {
      duamResponse: fixture,
      jasperUrl: "https://sigp.aparecida.go.gov.br/sig/jasperservlet?timestamp=123",
      jasperStatus: 200,
      pdfBuffer: Buffer.from("%PDF-1.7")
    },
    storagePaths
  );

  assert.equal(metadata.documentMasked, realDebtsFixture.documentMasked);
  assert.equal(metadata.report.nomeDoRelatorio, "duamiptu");
  assert.equal(metadata.capture.format, "pdf");
  assert.equal(metadata.pix.enabled, true);
});

test("AparecidaGuideMapper resolves masked storage path", () => {
  const mapper = new AparecidaGuideMapper();
  const storagePaths = mapper.resolveStoragePaths("54067594000187", 45282371, new Date("2026-06-02T10:00:00.000Z"));

  assert.match(storagePaths.rootDir, /storage[\\\/]guides[\\\/]aparecida[\\\/]2026-06-02[\\\/]54\.xxx\.xxx_xxxx-87[\\\/]45282371$/);
  assert.match(storagePaths.pdfPath, /duam\.pdf$/);
});

test("AparecidaGuideMapper falls back to HTML when PDF is absent", () => {
  const mapper = new AparecidaGuideMapper();
  const selection = createSelection();
  const storagePaths = mapper.resolveStoragePaths("54067594000187", 45282371, new Date("2026-06-02T10:00:00.000Z"));
  const metadata = mapper.buildMetadata(
    selection,
    fixture,
    {
      jasperHtml: '<embed original-url="https://sigp.aparecida.go.gov.br/sig/jasperservlet?timestamp=123">',
      jasperStatus: 200
    },
    storagePaths
  );
  const result = mapper.buildResult(
    45282371,
    0,
    "2026-02-27",
    storagePaths,
    {
      jasperHtml: '<embed original-url="https://sigp.aparecida.go.gov.br/sig/jasperservlet?timestamp=123">',
      jasperStatus: 200
    },
    metadata,
    fixture
  );

  assert.equal(result.format, "html");
  assert.equal(result.pdfPath, undefined);
  assert.match(result.htmlPath, /jasper-response\.html$/);
});

test("AparecidaGuideMapper normalizes HTML wrapper saved as fake PDF buffer", () => {
  const mapper = new AparecidaGuideMapper();
  const normalized = mapper.normalizeCaptureArtifacts({
    pdfBuffer: Buffer.from('<!doctype html><embed original-url="https://sigp.aparecida.go.gov.br/sig/jasperservlet?timestamp=123">')
  });

  assert.equal(normalized.pdfBuffer, undefined);
  assert.match(normalized.jasperHtml, /<!doctype html>/i);
  assert.equal(
    normalized.jasperUrl,
    "https://sigp.aparecida.go.gov.br/sig/jasperservlet?timestamp=123"
  );
});

test("AparecidaGuideMapper keeps htmlPath when real PDF and viewer HTML coexist", () => {
  const mapper = new AparecidaGuideMapper();
  const selection = createSelection();
  const storagePaths = mapper.resolveStoragePaths("54067594000187", 45282371, new Date("2026-06-02T10:00:00.000Z"));
  const capture = {
    pdfBuffer: Buffer.from("%PDF-1.7"),
    jasperHtml: '<!doctype html><embed original-url="https://sigp.aparecida.go.gov.br/sig/jasperservlet?timestamp=123">'
  };
  const metadata = mapper.buildMetadata(selection, fixture, capture, storagePaths);
  const result = mapper.buildResult(
    45282371,
    0,
    "2026-02-27",
    storagePaths,
    capture,
    metadata,
    fixture
  );

  assert.equal(result.format, "pdf");
  assert.match(result.pdfPath, /duam\.pdf$/);
  assert.match(result.htmlPath, /jasper-response\.html$/);
});

test("AparecidaGuideMapper throws on jasperservlet error", () => {
  const mapper = new AparecidaGuideMapper();

  assert.throws(() => {
    mapper.ensurePdfOrHtmlCaptured({
      jasperStatus: 500
    });
  }, /jasperservlet failed with HTTP 500/);
});
