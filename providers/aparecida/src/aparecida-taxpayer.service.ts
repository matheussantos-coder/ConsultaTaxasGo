import { Injectable } from "@nestjs/common";
import { resolveAparecidaEndpoints } from "./aparecida-endpoints";
import { AparecidaAttributes, AparecidaTaxpayer } from "./aparecida-types";
import { AparecidaHttpClient } from "./aparecida-http-client";

@Injectable()
export class AparecidaTaxpayerService {
  private readonly endpoints = resolveAparecidaEndpoints();

  constructor(private readonly httpClient: AparecidaHttpClient) {}

  async carregarAtributos(): Promise<AparecidaAttributes> {
    const response = await this.httpClient.post<AparecidaAttributes>(
      this.endpoints.CARREGAR_ATRIBUTOS,
      undefined,
      { includeSignature: true }
    );
    return response.data;
  }

  async pesquisarContribuintes(document: string): Promise<AparecidaTaxpayer[]> {
    const response = await this.httpClient.post<AparecidaTaxpayer[]>(
      this.endpoints.PESQUISAR_CONTRIBUINTES,
      this.buildPesquisarContribuintesPayload(document),
      { includeSignature: true }
    );
    return response.data;
  }

  buildPesquisarContribuintesPayload(document: string) {
    return {
      tipo_consulta: 1,
      tipo_certidao: 2,
      cpf_cnpj_obrigatorio: "S",
      cpfCNPJ: document,
      tabela: {},
      descricaoModuloAtual: "servicosonline",
      isConsultaText: false,
      moduloAtual: "24",
      nomeTelaAtualAutocomplete: null,
      propriedadeDescricao: "recnum",
      propriedadeValor: "recnum"
    };
  }
}
