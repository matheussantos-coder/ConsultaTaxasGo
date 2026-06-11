const test = require("node:test");
const assert = require("node:assert/strict");

const { AparecidaTaxpayerService } = require("../dist/index.js");

test("AparecidaTaxpayerService builds confirmed taxpayer-search payload", () => {
  const service = new AparecidaTaxpayerService({ post() {} });
  const payload = service.buildPesquisarContribuintesPayload("53214505000115");

  assert.deepEqual(payload, {
    tipo_consulta: 1,
    tipo_certidao: 2,
    cpf_cnpj_obrigatorio: "S",
    cpfCNPJ: "53214505000115",
    tabela: {},
    descricaoModuloAtual: "servicosonline",
    isConsultaText: false,
    moduloAtual: "24",
    nomeTelaAtualAutocomplete: null,
    propriedadeDescricao: "recnum",
    propriedadeValor: "recnum"
  });
});
