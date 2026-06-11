import { ProviderExecutionResult, ProviderMockDebt } from "@fiscal/shared";

export interface AparecidaSignatureHeaders {
  timestamp: string;
  signature?: string;
}

export interface AparecidaSession {
  token: string;
  moduleCode: string;
  login: string | null;
  bootstrapAt: string;
  headersToken?: string | null;
}

export interface AparecidaBootstrapPayload {
  modulo: string;
  token: string;
}

export interface AparecidaAttributes {
  espelho_economico_servicos_online?: boolean;
  isExibirNrconta?: boolean;
  isBotaoImprimeAmbiental?: string;
  isExibeParcelaUnica?: string;
  isUtilizarPgtoAvista?: boolean;
  isPersonalizaCertidao?: string;
  naoExibiDividaAtiva?: string;
  isRelatorioServicosOnlineJasper?: boolean;
  isMostrarLinkCertidao?: boolean;
  tipoDeConsultaContribuinte?: Array<{
    recnum: number;
    tipo_campo: number;
    descricao: string;
    acesso: string;
    tipo_servico: number;
    obrigatorio: string;
    id: number;
  }>;
  [key: string]: unknown;
}

export interface AparecidaTaxpayer {
  nome: string;
  ccp: number;
  cgc: number;
  pessoa_txt: string;
  inscricao: number | string;
  inicio_ativ: string;
  numero: string | null;
  quadra: string | null;
  lote: string | null;
  complem: string | null;
  logradouro: string | null;
  bairro: string | null;
  endereco?: string;
  formato?: string;
  nomeRelatorioOriginal?: string;
  [key: string]: unknown;
}

export interface AparecidaDebtReportConfig {
  nomeRelatorio: string;
  formatoRelatorio: string;
  endereco: string;
  [key: string]: unknown;
}

export interface AparecidaRawDebtItem {
  duam?: string | number;
  cci?: string | number;
  ccp?: string | number;
  exercicio?: string | number;
  mes?: string | number;
  receita?: string | number;
  parcela?: string | number;
  recnum?: string | number;
  parcela_descricao?: string;
  vencimento?: string;
  processo?: string | number;
  processo_descricao?: string;
  vl_sem_desc?: string | number;
  desconto?: string | number;
  vl_divida?: string | number;
  data_pgto?: string | null;
  pgto_parc?: string | number;
  divida_paga?: string | number;
  isdividirservicosonline?: boolean | string;
  max_parc_receita?: string | number;
  vl_min_parcelas?: string | number;
  divida_ativa?: string | number;
  divida_ativa_executada?: string | number;
  protesto_cartorio?: string | number;
  numero_certidao?: string;
  numero_peticao?: string;
  numero_protesto?: string;
  [key: string]: unknown;
}

export interface AparecidaDebtSearchResponse {
  valor_total_desconto: number;
  valor_total_debito: number;
  valor_total: number;
  listaRetorno: AparecidaRawDebtItem[];
  [key: string]: unknown;
}

export interface AparecidaMappedDebt extends ProviderMockDebt {
  municipalMetadata?: Record<string, unknown>;
}

export interface AparecidaMappedDebtResult {
  debts: AparecidaMappedDebt[];
  totalDebt: number;
  totalDiscount: number;
  totalPayable: number;
  contractStatus: "NO_TAXPAYER_FOUND" | "CONFIRMED_EMPTY_LIST" | "CONFIRMED_REAL_ITEMS";
}

export interface AparecidaProviderMetadata {
  mode: "http-first";
  logicalStatus: "ok" | "no_open_debts" | "taxpayer_not_found";
  contractStatus: "NO_TAXPAYER_FOUND" | "CONFIRMED_EMPTY_LIST" | "CONFIRMED_REAL_ITEMS";
  taxpayerCount: number;
  reason?: "taxpayer_not_found";
  selectedTaxpayer?: AparecidaTaxpayer;
  attributes?: AparecidaAttributes;
  reportConfig?: AparecidaDebtReportConfig;
  inscricoes?: string | string[];
  rawTotals?: {
    valor_total_desconto: number;
    valor_total_debito: number;
    valor_total: number;
  };
  capabilities?: {
    supportsDebtSearch: true;
    supportsGuideGeneration: true;
    guideGenerationMode: "browser-assisted";
    supportsPix: true;
    supportsPdfDownload: true;
  };
}

export type AparecidaProviderExecutionResult = ProviderExecutionResult & {
  metadata: AparecidaProviderMetadata;
};

export interface AparecidaHealthCheckResult {
  healthy: boolean;
  session: Pick<AparecidaSession, "moduleCode" | "bootstrapAt">;
  attributesLoaded: boolean;
}

export interface AparecidaHttpRequestOptions {
  method: "GET" | "POST";
  url: string;
  body?: unknown;
  includeSignature?: boolean;
  includeAuthToken?: boolean;
  headers?: Record<string, string>;
  timeoutMs?: number;
}

export interface AparecidaHttpResponse<T> {
  status: number;
  headers: Headers;
  data: T;
}
