const test = require("node:test");
const assert = require("node:assert/strict");
require("ts-node").register({
  transpileOnly: true,
  compilerOptions: {
    module: "commonjs",
    moduleResolution: "node"
  }
});

const {
  normalizeCity,
  isTargetCity
} = require("../../tools/import-contacts/contact-city-normalizer.ts");

test("normalizeCity aceita variacoes de Goiania e Aparecida de Goiania", () => {
  const valid = [
    "Goiânia",
    "GOIANIA",
    "Goiania",
    "Goiânia/GO",
    "GOIANIA - GO",
    "Aparecida de Goiânia",
    "APARECIDA DE GOIANIA",
    "Aparecida de Goiania",
    "APARECIDA DE GOIÂNIA",
    "Aparecida de Goiânia/GO"
  ];

  for (const value of valid) {
    assert.equal(isTargetCity(value), true, value);
  }

  assert.equal(normalizeCity("Goiânia/GO"), "GOIANIA");
  assert.equal(normalizeCity("APARECIDA DE GOIÂNIA"), "APARECIDA DE GOIANIA");
});

test("normalizeCity rejeita cidades fora do alvo", () => {
  const invalid = [
    "Brasília",
    "Anápolis",
    "Goiatuba",
    "Aparecida",
    "Aparecida do Rio Doce",
    "",
    null,
    undefined
  ];

  for (const value of invalid) {
    assert.equal(isTargetCity(value), false, String(value));
  }
});
