const test = require("node:test");
const assert = require("node:assert/strict");

const { GoianiaDuamKeyService } = require("../../providers/goiania/dist/index.js");

test("GoianiaDuamKeyService applies LPAD to inscription and installment", () => {
  const service = new GoianiaDuamKeyService();

  const key = service.generate({
    inscription: "5211476",
    paymentDate: "02/06/2026",
    rubrica: 2119,
    year: 2026,
    installment: 3,
    refam: 0
  });

  assert.equal(key, "0000000521147620260602211920260030");
});

test("GoianiaDuamKeyService accepts ISO date and non-001 installment", () => {
  const service = new GoianiaDuamKeyService();

  const key = service.generate({
    inscription: "987654321",
    paymentDate: "2026-12-31",
    rubrica: 9999,
    year: 2027,
    installment: 12,
    refam: 4
  });

  assert.equal(key, "0000098765432120261231999920270124");
});

test("GoianiaDuamKeyService preserves REFAM final digit", () => {
  const service = new GoianiaDuamKeyService();

  const key = service.generate({
    inscription: "123",
    paymentDate: "01/01/2027",
    rubrica: 2119,
    year: 2027,
    installment: 1,
    refam: 8
  });

  assert.equal(key.endsWith("8"), true);
});

test("GoianiaDuamKeyService supports multiple rubricas in sequence", () => {
  const service = new GoianiaDuamKeyService();

  const key = service.generate({
    inscription: "1234567",
    paymentDate: "15/07/2026",
    rubrica: [2119, 3001],
    year: 2026,
    installment: 5,
    refam: 0
  });

  assert.equal(key, "00000001234567202607152119300120260050");
});

test("GoianiaDuamKeyService validates known key generated from formula", () => {
  const service = new GoianiaDuamKeyService();

  assert.equal(
    service.validateKnownKey(
      {
        inscription: "5211476",
        paymentDate: "02/06/2026",
        rubrica: 2119,
        year: 2026,
        installment: 3,
        refam: 0
      },
      "0000000521147620260602211920260030"
    ),
    true
  );
});
