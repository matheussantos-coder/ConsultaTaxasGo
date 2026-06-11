const DEFAULT_BASE_URL = "https://sigp.aparecida.go.gov.br/sig";
const DEFAULT_CONSULTATION_URL = `${DEFAULT_BASE_URL}/app.html#/servicosonline/debito-contribuinte`;

export interface AparecidaEndpoints {
  BASE_URL: string;
  REST_BASE_URL: string;
  CONSULTATION_URL: string;
  GET_DADOS_OBRIGATORIOS: string;
  VALIDAR_LOGIN_PUBLICO: string;
  CARREGAR_ATRIBUTOS: string;
  PESQUISAR_CONTRIBUINTES: string;
  GET_INSCRICOES_CONTRIBUINTE: string;
  GET_DADOS_RELATORIO_EXTRATO_DIVIDA: string;
  ATUALIZA_DIVIDA_CONTRIBUINTE: string;
  PESQUISAR_DEBITOS: string;
  KEEP_ALIVE: string;
}

export function resolveAparecidaEndpoints(): AparecidaEndpoints {
  const baseUrl = (process.env.APARECIDA_BASE_URL?.trim() || DEFAULT_BASE_URL).replace(/\/+$/, "");
  const consultationUrl = process.env.APARECIDA_CONSULTATION_URL?.trim() || DEFAULT_CONSULTATION_URL;
  const restBaseUrl = `${baseUrl}/rest`;

  return {
    BASE_URL: baseUrl,
    REST_BASE_URL: restBaseUrl,
    CONSULTATION_URL: consultationUrl,
    GET_DADOS_OBRIGATORIOS: `${restBaseUrl}/sigController/getDadosObrigatorios`,
    VALIDAR_LOGIN_PUBLICO: `${restBaseUrl}/loginController/validarLoginParaModuloPublico`,
    CARREGAR_ATRIBUTOS: `${restBaseUrl}/servicoContribuinteController/carregarAtributos`,
    PESQUISAR_CONTRIBUINTES: `${restBaseUrl}/servicoContribuinteController/pesquisarContribuintes`,
    GET_INSCRICOES_CONTRIBUINTE: `${restBaseUrl}/servicoContribuinteController/getInscricoesDoContribuinte`,
    GET_DADOS_RELATORIO_EXTRATO_DIVIDA: `${restBaseUrl}/imovelController/getDadosRelatorioExtratoDivida`,
    ATUALIZA_DIVIDA_CONTRIBUINTE: `${restBaseUrl}/servicoContribuinteController/atualizaDividaContribuinte`,
    PESQUISAR_DEBITOS: `${restBaseUrl}/servicoContribuinteController/pesquisarDebitos`,
    KEEP_ALIVE: `${restBaseUrl}/sigController/controleDeSessaoExpiradaParaProcessamentosLongos`
  };
}
