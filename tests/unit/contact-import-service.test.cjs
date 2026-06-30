const test = require("node:test");
const assert = require("node:assert/strict");
require("ts-node").register({
  transpileOnly: true,
  compilerOptions: {
    module: "commonjs",
    moduleResolution: "node"
  }
});

const { parseContactImportRow } = require("../../tools/import-contacts/contact-row.parser.ts");

test("parseContactImportRow mapeia Goiania para inscricao municipal", () => {
  const row = parseContactImportRow(2, {
    cliente: "Cliente Goiania",
    "razao social": "Cliente Goiania Ltda",
    telefone: "(62) 99999-9999",
    email: "financeiro@cliente.com",
    cpf: "",
    cnpj: "47.395.612/0001-94",
    cidade: "Goiânia/GO",
    uf: "GO",
    ibge: "5208707",
    cnae: "6821801",
    "codigo servico_municipal": "1005",
    "item lista_servico": "10.05",
    aedf: "",
    "regime tributacao": "SIMPLES NACIONAL",
    "data suspensao": "",
    "data inicio_assinatura": "2024-01-01T00:00:00",
    "assinatura ativa": "Ativa",
    "emite nota_app": "Sim",
    certificado: "http://certificado.local/teste.pfx",
    "senha certificado": "segredo",
    "login prefeitura": "usuario",
    "senha prefeitura": "senha",
    "codigo acesso_simples": "codigo",
    "inscricao municipal": "5776686",
    "data validade": "2027-01-01T00:00:00"
  });

  assert.equal(row.normalizedCity, "GOIANIA");
  assert.equal(row.providerAccount.providerCode, "goiania");
  assert.equal(row.providerAccount.providerIdentifier, "5776686");
  assert.equal(row.primaryDocumentType, "CNPJ");
});

test("parseContactImportRow mapeia Aparecida para cpf/cnpj do contribuinte", () => {
  const row = parseContactImportRow(3, {
    cliente: "Cliente Aparecida",
    "razao social": "Cliente Aparecida Ltda",
    telefone: "(62) 98888-7777",
    email: "financeiro@aparecida.com",
    cpf: "",
    cnpj: "34.818.697/0001-24",
    cidade: "Aparecida de Goiânia/GO",
    uf: "GO",
    ibge: "5201405",
    cnae: "6821801",
    "codigo servico_municipal": "1005",
    "item lista_servico": "10.05",
    aedf: "",
    "regime tributacao": "SIMPLES NACIONAL",
    "data suspensao": "",
    "data inicio_assinatura": "2024-01-01T00:00:00",
    "assinatura ativa": "Ativa",
    "emite nota_app": "Sim",
    certificado: "",
    "senha certificado": "",
    "login prefeitura": "usuario",
    "senha prefeitura": "",
    "codigo acesso_simples": "",
    "inscricao municipal": "123456",
    "data validade": ""
  });

  assert.equal(row.normalizedCity, "APARECIDA DE GOIANIA");
  assert.equal(row.providerAccount.providerCode, "aparecida");
  assert.equal(row.providerAccount.providerIdentifier, "34818697000124");
  assert.equal(row.providerAccount.identifierType, "cpf_cnpj");
});
