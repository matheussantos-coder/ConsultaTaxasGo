import { Injectable } from "@nestjs/common";
import { Page, Response } from "playwright";
import {
  CaptchaRequiredProviderError,
  MunicipalBlockProviderError,
  NetworkProviderError,
  PortalUnavailableProviderError,
  ProviderExecutionContext,
  SelectorBrokenProviderError,
  SessionExpiredProviderError
} from "@fiscal/shared";
import { goianiaConsultationSelectors } from "../selectors/consultation.selectors";

@Injectable()
export class GoianiaNavigationService {
  readonly consultationUrl = "https://tributos.goiania.go.gov.br/PortalTributos/";

  async openConsultation(page: Page) {
    try {
      await page.goto(this.consultationUrl, {
        waitUntil: "domcontentloaded"
      });
    } catch (error) {
      throw new NetworkProviderError(
        error instanceof Error ? error.message : "Falha de rede no portal Goiania"
      );
    }
  }

  async prepareForm(
    page: Page,
    context: ProviderExecutionContext,
    metadata?: Record<string, unknown>
  ) {
    await page.locator(goianiaConsultationSelectors.registrationInput).evaluate((input) => {
      (input as HTMLInputElement).value = "";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
    }).catch(() => undefined);
    await page.fill(goianiaConsultationSelectors.registrationInput, "");
    await page.fill(goianiaConsultationSelectors.registrationInput, context.municipalRegistration);

    const captchaToken = String(metadata?.recaptchaToken ?? "");
    const hasCaptcha = Boolean(await page.locator(goianiaConsultationSelectors.captchaContainer).count());
    const paymentDate = String(metadata?.paymentDate ?? "");
    const allowLocalDueDateFallback =
      typeof metadata?.allowLocalDueDateFallback === "boolean"
        ? metadata.allowLocalDueDateFallback
        : false;
    let hasPaymentDateOptions = false;
    let usedHiddenPaymentDateFallback = false;

    try {
      await page.waitForFunction(
        (selector: string) => {
          const select = document.querySelector(selector) as HTMLSelectElement | null;
          return Boolean(select && select.options.length > 0);
        },
        goianiaConsultationSelectors.paymentDateSelect,
        { timeout: 5000 }
      );
      hasPaymentDateOptions = true;
    } catch {
      hasPaymentDateOptions = false;
    }

    if (paymentDate && !hasPaymentDateOptions && allowLocalDueDateFallback) {
      const injectedPaymentDateOption = await page.evaluate(
        ({ selector, value }: { selector: string; value: string }) => {
          const select = document.querySelector(selector) as HTMLSelectElement | null;
          if (!select || !value) {
            return false;
          }

          const existingOption = Array.from(select.options).find((option) => option.value === value);
          if (!existingOption) {
            const option = document.createElement("option");
            option.value = value;
            option.text = value;
            select.appendChild(option);
          }

          select.value = value;
          select.dispatchEvent(new Event("input", { bubbles: true }));
          select.dispatchEvent(new Event("change", { bubbles: true }));
          return select.options.length > 0;
        },
        {
          selector: goianiaConsultationSelectors.paymentDateSelect,
          value: paymentDate
        }
      );

      if (injectedPaymentDateOption) {
        hasPaymentDateOptions = true;
      } else {
        usedHiddenPaymentDateFallback = true;
      }
    }

    if (hasPaymentDateOptions) {
      let matchedPaymentDate = false;

      if (paymentDate) {
        const selectedByLabel = await page.selectOption(
          goianiaConsultationSelectors.paymentDateSelect,
          { label: paymentDate }
        ).catch(() => []);

        matchedPaymentDate = Array.isArray(selectedByLabel) && selectedByLabel.length > 0;

        if (!matchedPaymentDate) {
          const selectedByValue = await page.selectOption(
            goianiaConsultationSelectors.paymentDateSelect,
            { value: paymentDate }
          ).catch(() => []);

          matchedPaymentDate = Array.isArray(selectedByValue) && selectedByValue.length > 0;
        }

        if (!matchedPaymentDate) {
          matchedPaymentDate = await page.evaluate(
            ({ selector, target }: { selector: string; target: string }) => {
              const select = document.querySelector(selector) as HTMLSelectElement | null;
              if (!select) {
                return false;
              }

              const options = Array.from(select.options);
              const candidate = options.find((option) => option.value === target || option.textContent?.trim() === target);
              if (!candidate) {
                return false;
              }

              select.value = candidate.value;
              select.selectedIndex = options.indexOf(candidate);
              Array.from(select.options).forEach((option) => {
                option.selected = option === candidate;
              });
              select.dispatchEvent(new Event("input", { bubbles: true }));
              select.dispatchEvent(new Event("change", { bubbles: true }));
              select.dispatchEvent(new Event("blur", { bubbles: true }));

              return (
                select.value === candidate.value &&
                (select.selectedOptions?.[0]?.textContent?.trim() ?? "") === (candidate.textContent?.trim() ?? "")
              );
            },
            {
              selector: goianiaConsultationSelectors.paymentDateSelect,
              target: paymentDate
            }
          );
        }
      }

      if (!matchedPaymentDate && !paymentDate) {
        const firstValue = await page
          .locator(`${goianiaConsultationSelectors.paymentDateSelect} option`)
          .nth(0)
          .getAttribute("value");
        if (firstValue) {
          await page.selectOption(goianiaConsultationSelectors.paymentDateSelect, firstValue);
          matchedPaymentDate = true;
        }
      }

      if (!matchedPaymentDate && paymentDate) {
        const optionSelection = await page.evaluate(
          ({ selector, target }: { selector: string; target: string }) => {
            const select = document.querySelector(selector) as HTMLSelectElement | null;
            if (!select) {
              return false;
            }

            const options = Array.from(select.options);
            const candidate = options.find((option) => option.value === target || option.textContent?.trim() === target);
            if (!candidate) {
              return false;
            }

            select.value = candidate.value;
            select.dispatchEvent(new Event("input", { bubbles: true }));
            select.dispatchEvent(new Event("change", { bubbles: true }));
            return true;
          },
          {
            selector: goianiaConsultationSelectors.paymentDateSelect,
            target: paymentDate
          }
        );

        if (!optionSelection) {
          throw new SelectorBrokenProviderError("Data de pagamento nao encontrada no dropdown do PortalTributos");
        }
      }
    }

    if (paymentDate) {
      await page.evaluate(
        ({ selector, value, forceHidden }: { selector: string; value: string; forceHidden: boolean }) => {
          const select = document.querySelector(selector) as HTMLSelectElement | null;
          let hidden = document.querySelector('input[data-goiania-hidden-payment-date="true"]') as HTMLInputElement | null;

          if (!hidden && forceHidden) {
            hidden = document.createElement("input");
            hidden.type = "hidden";
            hidden.setAttribute("data-goiania-hidden-payment-date", "true");
            const form = select?.form ?? document.forms.namedItem("frm") ?? document.body;
            form.appendChild(hidden);
          }

          if (hidden) {
            hidden.name = forceHidden ? "data" : "";
            hidden.value = value;
          }

          if (select) {
            select.name = "data";
            if (value) {
              select.value = value;
            }
          }
        },
        {
          selector: goianiaConsultationSelectors.paymentDateSelect,
          value: paymentDate,
          forceHidden: usedHiddenPaymentDateFallback
        }
      );
    }

    if (captchaToken) {
      await page.evaluate(
        ({ selector, token }: { selector: string; token: string }) => {
          const fields = Array.from(document.querySelectorAll(selector)) as HTMLTextAreaElement[];
          if (fields.length === 0) {
            const createdField = document.createElement("textarea");
            createdField.name = "g-recaptcha-response";
            createdField.style.display = "none";
            document.body.appendChild(createdField);
            fields.push(createdField);
          }

          for (const field of fields) {
            field.value = token;
            field.innerHTML = token;
            field.dispatchEvent(new Event("input", { bubbles: true }));
            field.dispatchEvent(new Event("change", { bubbles: true }));
          }

          const callbackFunctions = new Set<(value: string) => unknown>();
          const visited = new Set<unknown>();
          const walk = (node: unknown) => {
            if (!node || typeof node !== "object" || visited.has(node)) {
              return;
            }

            visited.add(node);
            for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
              if (key === "callback" && typeof value === "function") {
                callbackFunctions.add(value as (value: string) => unknown);
                continue;
              }

              if (value && typeof value === "object") {
                walk(value);
              }
            }
          };

          walk((window as Window & { ___grecaptcha_cfg?: unknown }).___grecaptcha_cfg);
          for (const callback of callbackFunctions) {
            try {
              callback(token);
            } catch {
              // Best effort: some callbacks depend on transient widget state.
            }
          }
        },
        {
          selector: goianiaConsultationSelectors.recaptchaResponse,
          token: captchaToken
        }
      );
    }

    const selectedPaymentDate = await page.evaluate(
      ({ selector }: { selector: string }) => {
        const select = document.querySelector(selector) as HTMLSelectElement | null;
        if (select) {
          return select.selectedOptions?.[0]?.textContent?.trim() ?? select.value ?? "";
        }

        const hidden = document.querySelector('input[data-goiania-hidden-payment-date="true"]') as HTMLInputElement | null;
        return hidden?.value ?? "";
      },
      {
        selector: goianiaConsultationSelectors.paymentDateSelect
      }
    );

    const formStateBeforeSubmit = await this.getConsultationFormState(page);
    const paymentDateOptions = Array.isArray(formStateBeforeSubmit?.paymentDateOptions)
      ? formStateBeforeSubmit.paymentDateOptions
      : [];

    return {
      hasCaptcha,
      selectedPaymentDate,
      hasCaptchaToken: Boolean(captchaToken),
      hasPaymentDateOptions,
      usedHiddenPaymentDateFallback,
      dueDateExistsInDropdown: paymentDateOptions.some((option) =>
        option.value === selectedPaymentDate || option.text === selectedPaymentDate
      ),
      paymentDateOptions,
      formStateBeforeSubmit
    };
  }

  async getConsultationFormState(page: Page) {
    return this.inspectConsultationFormState(page);
  }

  async buildConsultationSubmitSnapshot(page: Page) {
    return page.evaluate((selectors) => {
      const form = document.querySelector(selectors.consultationForm) as HTMLFormElement | null;
      const recaptchaField = document.querySelector(selectors.recaptchaResponse) as HTMLTextAreaElement | null;
      const paymentSelect = document.querySelector(selectors.paymentDateSelect) as HTMLSelectElement | null;
      const fields = form
        ? Array.from(form.querySelectorAll("input,select,textarea"))
            .filter((field) => {
              const element = field as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
              if (!element.name) {
                return false;
              }
              if (element instanceof HTMLInputElement && /button|submit|image|reset/i.test(element.type)) {
                return false;
              }
              return true;
            })
            .map((field) => {
              const element = field as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
              return {
                name: element.name,
                value: element.value,
                tagName: element.tagName.toLowerCase(),
                type: element instanceof HTMLInputElement ? element.type : element.tagName.toLowerCase()
              };
            })
        : [];

      const params = new URLSearchParams();
      for (const field of fields) {
        params.append(field.name, field.value);
      }

      return {
        action: form?.action ?? null,
        method: form?.method ?? null,
        url: window.location.href,
        timestamp: new Date().toISOString(),
        formHtml: form?.outerHTML ?? null,
        fields,
        rawFormUrlEncoded: params.toString(),
        maskedFormUrlEncoded: params
          .toString()
          .replace(/(g-recaptcha-response=)([^&]*)/i, (_match, prefix, value) =>
            `${prefix}${value.length <= 8 ? "********" : `${value.slice(0, 3)}***${value.slice(-3)}`}`),
        paymentDate: paymentSelect?.selectedOptions?.[0]?.textContent?.trim() ?? paymentSelect?.value ?? "",
        paymentDateExistsInDropdown: Boolean(paymentSelect?.selectedOptions?.length),
        paymentDateSelectedInDom: Boolean(paymentSelect?.selectedOptions?.length),
        recaptchaTokenMasked: recaptchaField?.value
          ? recaptchaField.value.length <= 8
            ? "********"
            : `${recaptchaField.value.slice(0, 3)}***${recaptchaField.value.slice(-3)}`
          : ""
      };
    }, goianiaConsultationSelectors);
  }

  async inspectEmissionOptions(page: Page) {
    return page.evaluate(() => {
      const hiddenFields = Array.from(
        document.querySelectorAll('input[type="hidden"], textarea[name="g-recaptcha-response"]')
      ).map((field) => ({
        name: field.getAttribute("name"),
        id: field.getAttribute("id"),
        value: (field as HTMLInputElement | HTMLTextAreaElement).value
      }));

      const candidates = Array.from(
        document.querySelectorAll("input[type='button'], input[type='submit'], button, a")
      )
        .map((node, index) => {
          const element = node as HTMLInputElement | HTMLButtonElement | HTMLAnchorElement;
          const label = (node.textContent || (element as HTMLInputElement).value || "").trim();
          if (!/emitir|imprimir|guia|duam|boleto/i.test(label)) {
            return null;
          }

          const form = "form" in element ? element.form : null;
          return {
            index,
            tagName: node.tagName.toLowerCase(),
            label,
            id: node.getAttribute("id"),
            name: node.getAttribute("name"),
            href: node instanceof HTMLAnchorElement ? node.href || null : null,
            target: node.getAttribute("target"),
            onclick: node.getAttribute("onclick"),
            formAction: form?.getAttribute("action") ?? null,
            formMethod: form?.getAttribute("method") ?? null
          };
        })
        .filter((item): item is {
          index: number;
          tagName: string;
          label: string;
          id: string | null;
          name: string | null;
          href: string | null;
          target: string | null;
          onclick: string | null;
          formAction: string | null;
          formMethod: string | null;
        } => Boolean(item));

      return {
        hasEmissionAction: candidates.length > 0,
        candidates,
        hiddenFields
      };
    });
  }

  async selectFirstEnabledDebt(page: Page) {
    const candidate = page.locator('input[type="checkbox"]:not([disabled])').first();
    const count = await candidate.count();

    if (!count) {
      return null;
    }

    await candidate.check({ force: true });
    const checkboxId = await candidate.getAttribute("id");

    return page.evaluate((targetId) => {
      const input = targetId ? document.getElementById(targetId) as HTMLInputElement | null : null;
      const row = input?.closest("tr");
      const cells = Array.from(row?.querySelectorAll("td") ?? []).map((cell) => cell.textContent?.trim() ?? "");

      return {
        checkboxId: targetId,
        checked: Boolean(input?.checked),
        rowText: row?.textContent?.trim() ?? "",
        cells
      };
    }, checkboxId);
  }

  async triggerFirstEmissionAction(page: Page) {
    const selectedAction = await page.evaluate(() => {
      const nodes = Array.from(
        document.querySelectorAll("input[type='button'], input[type='submit'], button, a")
      );
      const element = nodes.find((node) => {
        const candidate = node as HTMLInputElement | HTMLButtonElement | HTMLAnchorElement;
        const label = (node.textContent || (candidate as HTMLInputElement).value || "").trim();
        return /emitir|imprimir|guia|duam|boleto/i.test(label);
      }) as (HTMLInputElement | HTMLButtonElement | HTMLAnchorElement | undefined);

      if (!element) {
        return null;
      }

      const form = "form" in element ? element.form : null;
      element.setAttribute("data-goiania-emission-target", "true");

      return {
        tagName: element.tagName.toLowerCase(),
        label: (element.textContent || (element as HTMLInputElement).value || "").trim(),
        id: element.getAttribute("id"),
        name: element.getAttribute("name"),
        href: element instanceof HTMLAnchorElement ? element.href || null : null,
        target: element.getAttribute("target"),
        onclick: element.getAttribute("onclick"),
        formAction: form?.getAttribute("action") ?? null,
        formMethod: form?.getAttribute("method") ?? null
      };
    });

    if (!selectedAction) {
      return {
        triggered: false,
        popupDetected: false,
        iframeCountBefore: await page.frames().length,
        iframeCountAfter: await page.frames().length,
        navigated: false,
        action: null,
        initialUrl: page.url(),
        finalUrl: page.url()
      };
    }

    const initialUrl = page.url();
    const iframeCountBefore = page.frames().length;
    const browserContext = page.context();
    const popupPromise = browserContext
      .waitForEvent("page", { timeout: 10_000 })
      .then(async (popup) => {
        await popup.waitForLoadState("domcontentloaded", { timeout: 10_000 }).catch(() => undefined);
        return popup;
      })
      .catch(() => null);
    const navigationPromise = page
      .waitForNavigation({
        waitUntil: "domcontentloaded",
        timeout: 10_000
      })
      .then(() => true)
      .catch(() => false);

    await page.locator('[data-goiania-emission-target="true"]').first().click();
    const [popupPage, navigated] = await Promise.all([popupPromise, navigationPromise]);
    const activePage = popupPage ?? page;

    await activePage.waitForLoadState("domcontentloaded").catch(() => undefined);

    const iframeCountAfter = activePage.frames().length;
    const finalUrl = activePage.url();

    await page.evaluate(() => {
      document
        .querySelector('[data-goiania-emission-target="true"]')
        ?.removeAttribute("data-goiania-emission-target");
    }).catch(() => undefined);

    return {
      triggered: true,
      popupDetected: popupPage !== null,
      iframeCountBefore,
      iframeCountAfter,
      navigated,
      action: selectedAction,
      initialUrl,
      finalUrl
    };
  }

  async submitPreparedForm(
    page: Page,
    input?: {
      registration?: string;
      paymentDate?: string;
      captchaToken?: string;
    }
  ) {
    const browserContext = page.context();
    const initialUrl = page.url();
    const debtsResponsePromise = browserContext
      .waitForEvent("response", {
        predicate: (response) => response.url().includes("DataActionConsultaDebitos"),
        timeout: 120000
      })
      .catch(() => null as Response | null);
    const popupPromise = browserContext
      .waitForEvent("page", { timeout: 10_000 })
      .then(async (popup) => {
        await popup.waitForLoadState("domcontentloaded", { timeout: 10_000 }).catch(() => undefined);
        return popup;
      })
      .catch(() => null);
    const navigationPromise = page
      .waitForNavigation({
        waitUntil: "domcontentloaded",
        timeout: 10_000
      })
      .then(() => page)
      .catch(() => null);

    const controllerExecution = input?.captchaToken
      ? await this.submitViaPortalTributosController(page, {
          registration: input.registration ?? "",
          paymentDate: input.paymentDate ?? "",
          captchaToken: input.captchaToken
        })
      : {
          attempted: false,
          success: false,
          action: null,
          errors: [],
          message: "controller-submit-skipped"
        };

    if (!controllerExecution.attempted) {
      await page.locator(goianiaConsultationSelectors.submitButton).click();
    }

    const [popupPage, navigatedPage] = await Promise.all([popupPromise, navigationPromise]);
    const activePage = await this.resolvePostSubmitPage(browserContext.pages(), popupPage ?? navigatedPage ?? page);

    await activePage.bringToFront().catch(() => undefined);
    await activePage.waitForLoadState("domcontentloaded").catch(() => undefined);
    const formStateAfterSubmit = await this.getConsultationFormState(activePage);
    const debtsResponse = await debtsResponsePromise;

    return {
      activePage,
      debtsResponse,
      controllerExecution,
      popupDetected: popupPage !== null,
      navigatedInPlace: navigatedPage === page,
      initialUrl,
      finalUrl: activePage.url(),
      formStateAfterSubmit
    };
  }

  async assertSuccessfulResult(page: Page) {
    await page.waitForLoadState("domcontentloaded").catch(() => undefined);
    const pageState = await page.evaluate((selectors) => ({
      text: (document.body?.innerText || "").toLowerCase(),
      hasCaptcha: Boolean(document.querySelector(selectors.captchaContainer)),
      hasRegistrationInput: Boolean(document.querySelector(selectors.registrationInput)),
      hasPaymentDateSelect: Boolean(document.querySelector(selectors.paymentDateSelect))
    }), goianiaConsultationSelectors);
    const text = pageState.text;

    if (text.includes("sess") && text.includes("expir")) {
      throw new SessionExpiredProviderError("Sessao do portal Goiania expirada");
    }

    if (
      text.includes("recaptcha") ||
      text.includes("captcha inv") ||
      text.includes("captcha inval") ||
      text.includes("faça a verificação") ||
      text.includes("faca a verificacao")
    ) {
      throw new CaptchaRequiredProviderError("Captcha invalido ou nao aceito pelo portal Goiania");
    }

    if (text.includes("acesso bloqueado") || text.includes("bloqueado")) {
      throw new MunicipalBlockProviderError("Portal Goiania bloqueou a execucao");
    }

    if (text.includes("indispon") || text.includes("manuten")) {
      throw new PortalUnavailableProviderError("Portal Goiania indisponivel apos submissao");
    }

    const stillOnLanding =
      pageState.hasCaptcha &&
      pageState.hasRegistrationInput &&
      pageState.hasPaymentDateSelect &&
      text.includes("informe o n") &&
      text.includes("aperte o bot");

    if (stillOnLanding) {
      throw new SelectorBrokenProviderError("Portal retornou para a landing apos o submit; tela real de debitos nao foi alcancada");
    }

    const hasDebtTable =
      text.includes("descricao do tributo") ||
      text.includes("descrição do tributo") ||
      text.includes("tributo") && text.includes("valor") && text.includes("venc") ||
      text.includes("selecione") && text.includes("guia") && text.includes("duam");

    if (!hasDebtTable) {
      throw new SelectorBrokenProviderError("Tabela de debitos real de Goiania nao encontrada");
    }
  }

  private async resolvePostSubmitPage(candidates: Page[], fallback: Page) {
    const deadline = Date.now() + 15_000;

    while (Date.now() < deadline) {
      const scoredPages = await Promise.all(
        candidates
          .filter((candidate) => !candidate.isClosed())
          .map(async (candidate) => ({
            candidate,
            score: await this.scoreCandidatePage(candidate)
          }))
      );
      const best = scoredPages.sort((left, right) => right.score - left.score)[0];

      if (best && best.score > 0) {
        return best.candidate;
      }

      await fallback.waitForTimeout(500);
    }

    return fallback;
  }

  private async scoreCandidatePage(page: Page) {
    try {
      await page.waitForLoadState("domcontentloaded", { timeout: 2_000 }).catch(() => undefined);
      const snapshot = await page.evaluate(() => ({
        url: window.location.href.toLowerCase(),
        title: (document.title || "").toLowerCase(),
        text: (document.body?.innerText || "").toLowerCase()
      }));

      let score = 0;

      if (snapshot.url.includes("scarr34000")) {
        score += 4;
      }
      if (snapshot.text.includes("descricao do tributo") || snapshot.text.includes("descri")) {
        score += 5;
      }
      if (snapshot.text.includes("gerar guia") || snapshot.text.includes("duam")) {
        score += 3;
      }
      if (snapshot.text.includes("debitos referentes") || snapshot.text.includes("debito")) {
        score += 2;
      }
      if (snapshot.title.includes("tributos")) {
        score += 1;
      }

      return score;
    } catch {
      return -1;
    }
  }

  private async inspectConsultationFormState(page: Page) {
    return page.evaluate((selectors) => {
      const form = document.querySelector(selectors.consultationForm) as HTMLFormElement | null;
      const paymentSelect = document.querySelector(selectors.paymentDateSelect) as HTMLSelectElement | null;
      const hiddenPaymentDate = document.querySelector(
        'input[data-goiania-hidden-payment-date="true"]'
      ) as HTMLInputElement | null;
      const recaptchaField = document.querySelector(selectors.recaptchaResponse) as HTMLTextAreaElement | null;
      const fields = form
        ? Array.from(form.querySelectorAll("input,select,textarea")).map((field) => ({
            tagName: field.tagName.toLowerCase(),
            name: field.getAttribute("name"),
            type: field.getAttribute("type") ?? field.tagName.toLowerCase(),
            value: (field as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement).value
          }))
        : [];

      return {
        routeUrl: window.location.href,
        formAction: form?.getAttribute("action") ?? null,
        formMethod: form?.getAttribute("method") ?? null,
        formHtml: form?.outerHTML ?? null,
        fields,
        paymentDateSelectedValue: paymentSelect?.value ?? hiddenPaymentDate?.value ?? "",
        paymentDateSelectedText:
          paymentSelect?.selectedOptions?.[0]?.textContent?.trim() ?? hiddenPaymentDate?.value ?? "",
        paymentDateOptions: paymentSelect
          ? Array.from(paymentSelect.options).map((option) => ({
              value: option.value,
              text: option.textContent?.trim() ?? "",
              selected: option.selected
            }))
          : [],
        hiddenPaymentDateField: hiddenPaymentDate
          ? {
              name: hiddenPaymentDate.name,
              value: hiddenPaymentDate.value
            }
          : null,
        recaptchaResponseLength: recaptchaField?.value?.length ?? 0
      };
    }, goianiaConsultationSelectors);
  }

  private async submitViaPortalTributosController(
    page: Page,
    input: {
      registration: string;
      paymentDate: string;
      captchaToken: string;
    }
  ) {
    const isoPaymentDate = this.toIsoDate(input.paymentDate);
    if (!isoPaymentDate) {
      return {
        attempted: false,
        success: false,
        action: null,
        errors: [],
        message: "invalid-payment-date"
      };
    }

    return page.evaluate(async ({ registration, isoPaymentDate, captchaToken }) => {
      const runtime = (window as Window & { OutSystems?: { Internal?: unknown } }).OutSystems?.Internal as {
        Controller?: {
          BaseViewController?: {
            activeScreen?: unknown;
          };
        };
        DataTypes?: {
          DataTypes?: Record<string, unknown>;
        };
        DataConversion?: {
          ServerDataConverter?: {
            from: (value: string, dataType: unknown) => unknown;
          };
        };
      } | undefined;
      const baseController = runtime?.Controller?.BaseViewController;
      const activeScreen = baseController?.activeScreen as {
        controller?: {
          callContext?: () => { withTimeout: (seconds: number) => unknown };
          validarReCaptcha$ServerAction?: (
            resposta: string,
            ipRemoto: boolean,
            callContext: unknown
          ) => Promise<{
            respostaVerificacaoOut?: {
              successAttr?: boolean;
              actionAttr?: string;
              errorCodesAttr?: { toArray?: () => string[]; length?: number; getItem?: (index: number) => string };
            };
          }>;
          consultarOnClick$Action?: (callContext: unknown) => Promise<unknown>;
        };
        model?: {
          variables?: Record<string, unknown>;
          flush?: () => void;
        };
      } | null;

      const controller = activeScreen?.controller;
      const model = activeScreen?.model;
      const dataTypes = runtime?.DataTypes?.DataTypes;
      const converter = runtime?.DataConversion?.ServerDataConverter;

      if (!controller || !model?.variables || !dataTypes || !converter) {
        return {
          attempted: false,
          success: false,
          action: null,
          errors: [],
          message: "portal-controller-unavailable"
        };
      }

      model.variables.inscricaoCadastralIn = converter.from(registration, dataTypes.Text);
      model.variables.processoIn = converter.from("", dataTypes.Text);
      model.variables.anoIn = converter.from("", dataTypes.Text);
      model.variables.parcelaIn = converter.from("", dataTypes.Text);
      model.variables.rubricaIn = converter.from("", dataTypes.Text);
      model.variables.referenciaIn = converter.from("", dataTypes.Text);
      model.variables.dataPagamentoVar = converter.from(isoPaymentDate, dataTypes.Date);

      const callContext = controller.callContext?.();
      if (!callContext || typeof callContext.withTimeout !== "function") {
        return {
          attempted: false,
          success: false,
          action: null,
          errors: [],
          message: "portal-call-context-unavailable"
        };
      }

      model.flush?.();
      const validation = await controller.validarReCaptcha$ServerAction?.(
        captchaToken,
        true,
        callContext.withTimeout(180)
      );
      const verification = validation?.respostaVerificacaoOut;
      const success = Boolean(verification?.successAttr);
      const action = verification?.actionAttr ?? null;
      const errors =
        typeof verification?.errorCodesAttr?.toArray === "function"
          ? verification.errorCodesAttr.toArray()
          : Array.from({ length: Number(verification?.errorCodesAttr?.length ?? 0) }, (_value, index) =>
              verification?.errorCodesAttr?.getItem?.(index) ?? ""
            ).filter(Boolean);

      model.variables.isSucessoVar = success;
      if (success) {
        await controller.consultarOnClick$Action?.(callContext);
      }

      return {
        attempted: true,
        success,
        action,
        errors,
        message: success ? "portal-controller-submit-ok" : "portal-controller-submit-failed"
      };
    }, {
      registration: input.registration,
      isoPaymentDate,
      captchaToken: input.captchaToken
    });
  }

  private toIsoDate(value: string) {
    const parts = value.split("/");
    if (parts.length !== 3) {
      return null;
    }

    const [day, month, year] = parts;
    if (!day || !month || !year) {
      return null;
    }

    return `${year}-${month}-${day}`;
  }
}
