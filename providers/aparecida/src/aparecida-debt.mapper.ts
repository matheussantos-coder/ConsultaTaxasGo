import { Injectable } from "@nestjs/common";
import { AparecidaDebtSearchResponse, AparecidaMappedDebtResult, AparecidaRawDebtItem } from "./aparecida-types";

@Injectable()
export class AparecidaDebtMapper {
  map(response: AparecidaDebtSearchResponse): AparecidaMappedDebtResult {
    const items = Array.isArray(response.listaRetorno) ? response.listaRetorno : [];

    return {
      debts: items.map((item) => this.mapItem(item)),
      totalDebt: Number(response.valor_total_debito || 0),
      totalDiscount: Number(response.valor_total_desconto || 0),
      totalPayable: Number(response.valor_total || 0),
      contractStatus: items.length === 0 ? "CONFIRMED_EMPTY_LIST" : "CONFIRMED_REAL_ITEMS"
    };
  }

  private mapItem(item: AparecidaRawDebtItem) {
    const totalAmount = this.toNumber(item.vl_divida);
    const discount = this.toNumber(item.desconto);
    const principal = this.toNumber(item.vl_sem_desc);
    const year = this.toOptionalNumber(item.exercicio) ?? 0;
    const installment = this.toOptionalNumber(item.parcela);
    const dueDate = this.toOptionalDate(item.vencimento);
    const paymentDate = this.toOptionalDate(item.data_pgto);
    const receipt = item.receita == null ? "UNKNOWN" : String(item.receita);
    const descriptionParts = [
      typeof item.receita === "string" ? item.receita : null,
      typeof item.parcela_descricao === "string" ? item.parcela_descricao : null,
      typeof item.processo_descricao === "string" && item.processo_descricao !== "Inexistente"
        ? item.processo_descricao
        : null
    ].filter(Boolean);
    const municipalKey = item.duam == null ? undefined : String(item.duam);
    const debtReference = [municipalKey ?? "sem-duam", year || "sem-exercicio", installment ?? "sem-parcela"].join(":");

    return {
      type: receipt,
      year,
      amount: totalAmount,
      totalAmount,
      principalAmount: principal,
      penaltyAmount: 0,
      interestAmount: 0,
      dueDate: dueDate ?? undefined,
      description: descriptionParts.join(" | ") || undefined,
      installment,
      municipalKey,
      municipalMetadata: {
        contractStatus: "confirmed-real-debt-contract",
        debtReference,
        raw: item,
        identifiers: {
          duam: item.duam ?? null,
          recnum: item.recnum ?? null,
          ccp: item.ccp ?? null,
          cci: item.cci ?? null
        },
        classification: {
          receita: item.receita ?? null,
          exercicio: item.exercicio ?? null,
          mes: item.mes ?? null,
          parcela: item.parcela ?? null,
          parcela_descricao: item.parcela_descricao ?? null,
          processo: item.processo ?? null,
          processo_descricao: item.processo_descricao ?? null
        },
        financial: {
          vl_sem_desc: principal,
          desconto: discount,
          vl_divida: totalAmount,
          vl_min_parcelas: this.toNumber(item.vl_min_parcelas),
          max_parc_receita: this.toOptionalNumber(item.max_parc_receita) ?? null
        },
        status: {
          data_pgto: paymentDate,
          pgto_parc: item.pgto_parc ?? null,
          divida_paga: this.toOptionalNumber(item.divida_paga) ?? null,
          divida_ativa: this.toOptionalNumber(item.divida_ativa) ?? null,
          divida_ativa_executada: this.toOptionalNumber(item.divida_ativa_executada) ?? null,
          protesto_cartorio: this.toOptionalNumber(item.protesto_cartorio) ?? null,
          isdividirservicosonline: item.isdividirservicosonline ?? null
        },
        legal: {
          numero_certidao: item.numero_certidao ?? null,
          numero_peticao: item.numero_peticao ?? null,
          numero_protesto: item.numero_protesto ?? null
        },
        normalized: {
          dueDate,
          paymentDate,
          receipt
        },
        desconto: discount,
        rawKeys: Object.keys(item).sort()
      }
    };
  }

  private toNumber(value: unknown) {
    const numeric = Number(value ?? 0);
    return Number.isFinite(numeric) ? numeric : 0;
  }

  private toOptionalNumber(value: unknown) {
    const numeric = Number(value);
    return Number.isFinite(numeric) ? numeric : undefined;
  }

  private toOptionalDate(value: unknown) {
    if (typeof value !== "string" || !value.trim()) {
      return null;
    }

    const normalized = value.trim();
    return /^\d{4}-\d{2}-\d{2}$/.test(normalized) ? normalized : null;
  }
}
