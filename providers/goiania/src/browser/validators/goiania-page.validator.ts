import { Injectable } from "@nestjs/common";
import { Page } from "playwright";
import {
  PortalUnavailableProviderError,
  SelectorBrokenProviderError
} from "@fiscal/shared";
import { goianiaConsultationSelectors } from "../selectors/consultation.selectors";

@Injectable()
export class GoianiaPageValidator {
  async ensureConsultationForm(page: Page) {
    await page.waitForLoadState("domcontentloaded");
    await page.waitForFunction(
      ({ registrationSelector, paymentDateSelector }) => {
        const registration = document.querySelector(registrationSelector);
        const paymentDate = document.querySelector(paymentDateSelector);
        return Boolean(registration && paymentDate);
      },
      {
        registrationSelector: "#Input_InscricaoCadastral",
        paymentDateSelector: "#Input_DataPagamento"
      },
      {
        timeout: 120_000
      }
    ).catch(() => undefined);

    const inputCount = await page.locator(goianiaConsultationSelectors.registrationInput).count();
    if (!inputCount) {
      await this.ensurePortalAvailable(page);
      throw new SelectorBrokenProviderError("Goiania consultation registration selector not found");
    }
  }

  async ensurePortalAvailable(page: Page) {
    const bodyText = (await page.locator(goianiaConsultationSelectors.pageBody).innerText()).toLowerCase();
    const titleText = (await page.title()).toLowerCase();
    const combinedText = `${titleText}\n${bodyText}`;

    if (
      combinedText.includes("indispon") ||
      combinedText.includes("manuten") ||
      combinedText.includes("temporariamente") ||
      combinedText.includes("service unavailable") ||
      combinedText.includes("http error 503") ||
      combinedText.includes("503")
    ) {
      throw new PortalUnavailableProviderError("Portal de Goiania indisponivel no momento (503 Service Unavailable)");
    }
  }
}
