import { Injectable } from "@nestjs/common";

interface GoianiaDuamKeyInput {
  inscription: string;
  paymentDate: string;
  rubrica: string | number | Array<string | number>;
  year: string | number;
  installment: string | number;
  refam: string | number;
}

@Injectable()
export class GoianiaDuamKeyService {
  generate(input: GoianiaDuamKeyInput) {
    const inscription = String(input.inscription).replace(/\D/g, "").padStart(14, "0");
    const paymentDate = this.toCompactDate(input.paymentDate);
    const rubrica = this.normalizeRubrica(input.rubrica);
    const year = String(input.year).replace(/\D/g, "");
    const installment = String(input.installment).replace(/\D/g, "").padStart(3, "0");
    const refam = String(input.refam).replace(/\D/g, "") || "0";
    return `${inscription}${paymentDate}${rubrica}${year}${installment}${refam.slice(-1)}`;
  }

  validateKnownKey(input: GoianiaDuamKeyInput, expectedKey: string) {
    return this.generate(input) === expectedKey;
  }

  private toCompactDate(value: string) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      return value.replace(/-/g, "");
    }

    if (/^\d{2}\/\d{2}\/\d{4}$/.test(value)) {
      const [day, month, year] = value.split("/");
      return `${year}${month}${day}`;
    }

    throw new Error(`Formato de data invalido para chave DUAM: ${value}`);
  }

  private normalizeRubrica(value: string | number | Array<string | number>) {
    const rubricas = Array.isArray(value) ? value : [value];
    const normalized = rubricas
      .map((item) => String(item).replace(/\D/g, ""))
      .filter(Boolean);

    if (!normalized.length) {
      throw new Error("Rubrica invalida para chave DUAM");
    }

    return normalized.join("");
  }
}
