import { Injectable } from "@nestjs/common";
import { resolveAparecidaEndpoints } from "./aparecida-endpoints";
import {
  AparecidaDebtReportConfig,
  AparecidaDebtSearchResponse,
  AparecidaTaxpayer
} from "./aparecida-types";
import { AparecidaHttpClient } from "./aparecida-http-client";

@Injectable()
export class AparecidaDebtService {
  private readonly endpoints = resolveAparecidaEndpoints();

  constructor(private readonly httpClient: AparecidaHttpClient) {}

  async getInscricoesDoContribuinte(ccp: number): Promise<string | string[]> {
    const response = await this.httpClient.post<string | string[]>(
      `${this.endpoints.GET_INSCRICOES_CONTRIBUINTE}?ccp=${ccp}`,
      undefined,
      { includeSignature: true }
    );
    return response.data;
  }

  async atualizaDividaContribuinte(ccp: number): Promise<void> {
    await this.httpClient.post(
      `${this.endpoints.ATUALIZA_DIVIDA_CONTRIBUINTE}?ccp=${ccp}`,
      undefined,
      { includeSignature: true }
    );
  }

  async getDadosRelatorioExtratoDivida(): Promise<AparecidaDebtReportConfig> {
    const response = await this.httpClient.post<AparecidaDebtReportConfig>(
      this.endpoints.GET_DADOS_RELATORIO_EXTRATO_DIVIDA,
      undefined,
      { includeSignature: true }
    );
    return response.data;
  }

  async pesquisarDebitos(input: AparecidaTaxpayer): Promise<AparecidaDebtSearchResponse> {
    const response = await this.httpClient.post<AparecidaDebtSearchResponse>(
      this.endpoints.PESQUISAR_DEBITOS,
      input,
      { includeSignature: true }
    );
    return response.data;
  }
}
