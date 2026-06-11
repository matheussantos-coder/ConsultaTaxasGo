const test = require("node:test");
const assert = require("node:assert/strict");

const fixture = require("./fixtures/no-debts.fixture.json");
const realDebtsFixture = require("./fixtures/real-debts.fixture.json");
const { AparecidaDebtMapper } = require("../dist/index.js");

test("AparecidaDebtMapper handles empty listaRetorno defensively", () => {
  const mapper = new AparecidaDebtMapper();
  const result = mapper.map(fixture.debtResponse);

  assert.deepEqual(result.debts, []);
  assert.equal(result.totalDebt, 0);
  assert.equal(result.totalDiscount, 0);
  assert.equal(result.totalPayable, 0);
  assert.equal(result.contractStatus, "CONFIRMED_EMPTY_LIST");
});

test("AparecidaDebtMapper maps confirmed real debt contract", () => {
  const mapper = new AparecidaDebtMapper();
  const result = mapper.map(realDebtsFixture.debtResponse);

  assert.equal(result.contractStatus, "CONFIRMED_REAL_ITEMS");
  assert.equal(result.debts.length, 2);
  assert.equal(result.totalDebt, 884.88);
  assert.equal(result.totalPayable, 884.88);

  const firstDebt = result.debts[0];
  assert.equal(firstDebt.type, "TL/ASAN");
  assert.equal(firstDebt.year, 2026);
  assert.equal(firstDebt.amount, 276.53);
  assert.equal(firstDebt.dueDate, "2026-02-27");
  assert.equal(firstDebt.installment, 0);
  assert.equal(firstDebt.municipalKey, "45282371");
  assert.equal(firstDebt.description, "TL/ASAN | Unica");
  assert.equal(firstDebt.municipalMetadata.contractStatus, "confirmed-real-debt-contract");
  assert.equal(firstDebt.municipalMetadata.identifiers.recnum, 74500239);
  assert.equal(firstDebt.municipalMetadata.status.divida_ativa, 0);
  assert.equal(firstDebt.municipalMetadata.legal.numero_protesto, "");
  assert.equal(firstDebt.municipalMetadata.normalized.paymentDate, null);
});
