import { Injectable } from "@nestjs/common";
import { Page } from "playwright";
import { ParserFailureProviderError } from "@fiscal/shared";

export interface GoianiaExtractedDebtRow {
  description: string;
  year: number;
  installment: number;
  dueDate: string;
  principalAmount: number;
  additionalAmount: number;
  totalAmount: number;
}

export interface GoianiaExtractedPayload {
  ownerName: string | null;
  registration: string;
  validityDate: string | null;
  debts: GoianiaExtractedDebtRow[];
}

@Injectable()
export class GoianiaConsultationExtractor {
  async extract(page: Page): Promise<GoianiaExtractedPayload> {
    const extracted = await page.evaluate(() => {
      const normalizeNumber = (value: string) => {
        const cleaned = value.replace(/\./g, "").replace(",", ".").replace(/[^\d.-]/g, "");
        return cleaned ? Number(cleaned) : 0;
      };

      const textContent = document.body.innerText;
      const detailsText = Array.from(document.querySelectorAll("#DetalhesConsulta span"))
        .map((node) => (node.textContent ?? "").replace(/\s+/g, " ").trim())
        .filter(Boolean);
      const ownerMatch = textContent.match(/Nome\s+([^\n]+)/i);
      const registrationMatch = textContent.match(/Inscri[çcÇC][aãÃA]o\s+([\d.\- ]+)/i);
      const validityMatch = textContent.match(/Validade\s+([0-9]{2}\/[0-9]{2}\/[0-9]{4})/i);
      const debts: Array<GoianiaExtractedDebtRow> = [];

      const rows = Array.from(document.querySelectorAll("table tbody tr"));
      for (const row of rows) {
        const cells = Array.from(row.querySelectorAll("td")).map((cell) =>
          (cell.textContent ?? "").replace(/\s+/g, " ").trim()
        );

        if (cells.length < 9) {
          continue;
        }

        const year = Number(cells[2] ?? "");
        if (!Number.isFinite(year) || year < 1900 || year > 2100) {
          continue;
        }

        debts.push({
          description: cells[1] ?? "",
          year,
          installment: Number(cells[3] ?? "0") || 0,
          dueDate: cells[5] ?? "",
          principalAmount: normalizeNumber(cells[6] ?? "0"),
          additionalAmount: normalizeNumber(cells[7] ?? "0"),
          totalAmount: normalizeNumber(cells[8] ?? "0")
        });
      }

      return {
        ownerName: detailsText[1] ?? ownerMatch?.[1]?.trim() ?? null,
        registration: (detailsText[0] ?? registrationMatch?.[1]?.trim() ?? "").replace(/\s+/g, ""),
        validityDate: validityMatch?.[1]?.trim() ?? null,
        debts
      };
    });

    if (!extracted.registration || !extracted.debts.length) {
      throw new ParserFailureProviderError("Falha ao extrair debitos reais de Goiania");
    }

    return extracted;
  }
}
