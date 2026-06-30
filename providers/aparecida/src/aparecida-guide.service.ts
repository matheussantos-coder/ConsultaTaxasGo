import { mkdir, writeFile } from "fs/promises";
import { Injectable } from "@nestjs/common";
import { ParserFailureProviderError, SelectorBrokenProviderError } from "@fiscal/shared";
import { chromium } from "playwright";
import type { Browser, BrowserContext, Page, Response } from "playwright";
import { resolveAparecidaEndpoints } from "./aparecida-endpoints";
import { AparecidaDebtMapper } from "./aparecida-debt.mapper";
import { AparecidaDebtService } from "./aparecida-debt.service";
import { AparecidaGuideMapper } from "./aparecida-guide.mapper";
import {
  AparecidaGuideArtifactCapture,
  AparecidaGuideRequest,
  AparecidaGuideResult,
  AparecidaGuideSelectionContext
} from "./aparecida-guide.types";
import { AparecidaSessionService } from "./aparecida-session.service";
import { AparecidaTaxpayerService } from "./aparecida-taxpayer.service";
import { AparecidaMappedDebt } from "./aparecida-types";

@Injectable()
export class AparecidaGuideService {
  private readonly endpoints = resolveAparecidaEndpoints();
  private readonly timeoutMs = Number(process.env.APARECIDA_GUIDE_TIMEOUT_MS || "45000");

  constructor(
    private readonly sessionService: AparecidaSessionService,
    private readonly taxpayerService: AparecidaTaxpayerService,
    private readonly debtService: AparecidaDebtService,
    private readonly debtMapper: AparecidaDebtMapper,
    private readonly guideMapper: AparecidaGuideMapper = new AparecidaGuideMapper()
  ) {}

  async generateGuide(input: AparecidaGuideRequest): Promise<AparecidaGuideResult> {
    const selection = await this.resolveSelectionContext(input);
    const paymentDate = this.resolvePaymentDate(input.paymentDate, selection.selectedDebt.dueDate);
    const storagePaths = this.guideMapper.resolveStoragePaths(input.document, input.duam);
    await this.ensureStorage(storagePaths.rootDir, storagePaths.screenshotsDir);

    const capture: AparecidaGuideArtifactCapture = {};
    let browser: Browser | null = null;
    let context: BrowserContext | null = null;
    let page: Page | null = null;
    let finalPage: Page | null = null;

    try {
      browser = await chromium.launch({
        headless: input.headless ?? this.resolveHeadlessDefault(),
        executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
        slowMo: input.slowMo
      });
      context = await browser.newContext({
        ignoreHTTPSErrors: true,
        viewport: { width: 1440, height: 960 }
      });
      page = await context.newPage();

      this.attachNetworkCapture(context, capture);

      await this.gotoWithRetry(page, this.endpoints.CONSULTATION_URL, capture);
      await page.waitForTimeout(8000);
      await this.captureScreenshot(page, storagePaths.screenshotsDir, "01-landing.png");

      await this.searchTaxpayerInBrowser(page, input.document);
      await page.waitForTimeout(7000);
      await this.captureScreenshot(page, storagePaths.screenshotsDir, "02-after-taxpayer-search.png");

      await this.openDebtsInBrowser(page);
      await page.waitForTimeout(10000);
      await this.captureScreenshot(page, storagePaths.screenshotsDir, "03-after-debt-search.png");

      await this.openDebtPrintPopup(page, input.duam, capture);
      await page.waitForTimeout(7000);
      await this.captureScreenshot(page, storagePaths.screenshotsDir, "04-popup-duam-open.png");

      finalPage = await this.submitPrintAndWaitForArtifact(context, page, capture);
      if (finalPage) {
        capture.jasperHtml = await finalPage.content().catch(() => capture.jasperHtml);
      }
      await this.tryFetchRealPdfFromViewer(context, capture);
      await this.tryRenderPdfFallback(context, finalPage ?? page, capture);
      await page.waitForTimeout(12000);

      await this.captureScreenshot(page, storagePaths.screenshotsDir, "05-after-print-attempt.png");
      if (finalPage) {
        await this.captureScreenshot(finalPage, storagePaths.screenshotsDir, "06-after-page-print.png");
      }

      const duamResponse = capture.duamResponse
        ? this.guideMapper.mapDuamResponse(capture.duamResponse)
        : undefined;
      this.guideMapper.ensurePdfOrHtmlCaptured(capture);
      const metadata = this.guideMapper.buildMetadata(selection, duamResponse, capture, storagePaths);
      const result = this.guideMapper.buildResult(
        input.duam,
        input.parcela ?? Number(selection.selectedDebt.installment ?? 0),
        paymentDate,
        storagePaths,
        capture,
        metadata,
        duamResponse
      );

      await this.persistArtifacts(storagePaths, {
        input,
        selection,
        paymentDate,
        result,
        duamResponse,
        capture
      });

      return result;
    } finally {
      await finalPage?.close().catch(() => undefined);
      await page?.close().catch(() => undefined);
      await context?.close().catch(() => undefined);
      await browser?.close().catch(() => undefined);
    }
  }

  resolvePaymentDate(requestedPaymentDate: string | undefined, debtDueDate: string | undefined) {
    const value = requestedPaymentDate ?? debtDueDate;

    if (!value) {
      throw new ParserFailureProviderError("Aparecida selected debt has no due date for guide generation");
    }

    const isoDate = /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : this.parseBrDateToIso(value);
    if (!isoDate) {
      throw new ParserFailureProviderError(`Aparecida payment date is invalid: ${value}`);
    }

    return isoDate;
  }

  async persistArtifacts(
    storagePaths: ReturnType<AparecidaGuideMapper["resolveStoragePaths"]>,
    payload: {
      input: AparecidaGuideRequest;
      selection: AparecidaGuideSelectionContext;
      paymentDate: string;
      result: AparecidaGuideResult;
      duamResponse?: Record<string, unknown>;
      capture: AparecidaGuideArtifactCapture;
    }
  ) {
    const normalizedCapture = this.guideMapper.normalizeCaptureArtifacts(payload.capture);

    await writeFile(storagePaths.metadataPath, JSON.stringify({
      providerCode: "aparecida",
      mode: "browser-assisted",
      generatedAt: new Date().toISOString(),
      documentMasked: payload.selection.documentMasked,
      duam: payload.input.duam,
      parcela: payload.result.parcela,
      paymentDate: payload.paymentDate,
      jasperUrl: normalizedCapture.jasperUrl ?? this.guideMapper.extractJasperUrl(normalizedCapture.jasperHtml),
      selectedTaxpayer: payload.selection.selectedTaxpayer,
      selectedDebt: payload.selection.selectedDebt
    }, null, 2));

    await writeFile(storagePaths.guideResultPath, JSON.stringify(payload.result, null, 2));
    await writeFile(storagePaths.duamResponsePath, JSON.stringify(payload.duamResponse ?? {}, null, 2));

    if (normalizedCapture.jasperHtml) {
      await writeFile(storagePaths.jasperHtmlPath, normalizedCapture.jasperHtml, "utf8");
    }

    if (normalizedCapture.pdfBuffer?.byteLength && this.guideMapper.isPdfBuffer(normalizedCapture.pdfBuffer)) {
      await writeFile(storagePaths.pdfPath, normalizedCapture.pdfBuffer);
    }
  }

  private attachNetworkCapture(context: BrowserContext, capture: AparecidaGuideArtifactCapture) {
    context.on("response", async (response: Response) => {
      try {
        const url = response.url();

        if (url.includes("/imprimirDuamInformandoData")) {
          capture.imprimirDuamCaptured = true;
          try {
            capture.duamResponse = await response.json();
          } catch {
            capture.duamResponse = undefined;
          }
        }

        if (url.includes("/iniciarImpressaoDeRelatorio")) {
          capture.iniciarImpressaoCaptured = true;
        }

        if (!url.includes("/jasperservlet")) {
          return;
        }

        capture.jasperservletCaptured = true;
        capture.jasperStatus = response.status();
        capture.jasperUrl = url;
        capture.pdfContentType = response.headers()["content-type"] || "";

        const rawBody = await response.body().catch(() => null);
        if (!rawBody?.byteLength) {
          return;
        }

        const body = Buffer.from(rawBody);
        const viewerHtml = this.guideMapper.decodeBufferAsHtml(body);
        if (this.guideMapper.isPdfBuffer(body)) {
          capture.pdfBuffer = body;
          capture.pdfSourceUrl = url;
          return;
        }

        if (viewerHtml) {
          capture.jasperHtml = viewerHtml;
          capture.jasperUrl = this.guideMapper.extractJasperUrl(viewerHtml) ?? capture.jasperUrl;
          return;
        }

        if (capture.pdfContentType?.includes("application/pdf")) {
          capture.pdfBuffer = body;
          capture.pdfSourceUrl = url;
        }
      } catch {
        return;
      }
    });
  }

  private async tryFetchRealPdfFromViewer(
    context: BrowserContext,
    capture: AparecidaGuideArtifactCapture
  ) {
    const normalizedCapture = this.guideMapper.normalizeCaptureArtifacts(capture);
    if (normalizedCapture.pdfBuffer && this.guideMapper.isPdfBuffer(normalizedCapture.pdfBuffer)) {
      capture.pdfBuffer = normalizedCapture.pdfBuffer;
      return;
    }

    const originalUrl = normalizedCapture.jasperUrl ?? this.guideMapper.extractJasperUrl(normalizedCapture.jasperHtml);
    if (!originalUrl || originalUrl.startsWith("chrome-extension://")) {
      return;
    }

    const response = await this.fetchViewerArtifactWithRetry(context, originalUrl, capture);
    if (!response) {
      return;
    }

    const body = Buffer.from(await response.body());
    const contentType = response.headers()["content-type"] || "";
    if (this.guideMapper.isPdfBuffer(body)) {
      capture.pdfBuffer = body;
      capture.pdfSourceUrl = originalUrl;
      capture.pdfContentType = contentType;
      capture.fetchError = null;
      return;
    }

    const viewerHtml = this.guideMapper.decodeBufferAsHtml(body);
    if (viewerHtml) {
      capture.jasperHtml = viewerHtml;
      capture.jasperUrl = this.guideMapper.extractJasperUrl(viewerHtml) ?? originalUrl;
      capture.pdfBuffer = undefined;
      capture.pdfContentType = contentType;
      capture.fetchError = null;
    }
  }

  private async tryRenderPdfFallback(
    context: BrowserContext,
    page: Page,
    capture: AparecidaGuideArtifactCapture
  ) {
    const normalizedCapture = this.guideMapper.normalizeCaptureArtifacts(capture);
    if (normalizedCapture.pdfBuffer && this.guideMapper.isPdfBuffer(normalizedCapture.pdfBuffer)) {
      capture.pdfBuffer = normalizedCapture.pdfBuffer;
      return;
    }

    const direct = await this.tryRenderPdf(page);
    if (direct) {
      capture.pdfBuffer = direct;
      capture.pdfSourceUrl = capture.pdfSourceUrl ?? page.url();
      capture.pdfContentType = "application/pdf";
      return;
    }

    if (!normalizedCapture.jasperHtml?.trim()) {
      return;
    }

    const offlinePage = await context.newPage();
    try {
      await offlinePage.setContent(normalizedCapture.jasperHtml, {
        waitUntil: "domcontentloaded"
      });
      const offlinePdf = await this.tryRenderPdf(offlinePage);
      if (offlinePdf) {
        capture.pdfBuffer = offlinePdf;
        capture.pdfSourceUrl = capture.pdfSourceUrl ?? (capture.jasperUrl ?? page.url());
        capture.pdfContentType = "application/pdf";
      }
    } finally {
      await offlinePage.close().catch(() => undefined);
    }
  }

  private async resolveSelectionContext(input: AparecidaGuideRequest): Promise<AparecidaGuideSelectionContext> {
    await this.sessionService.bootstrap();
    const taxpayers = await this.taxpayerService.pesquisarContribuintes(input.document);
    const selectedTaxpayer = taxpayers[0];

    if (!selectedTaxpayer) {
      throw new ParserFailureProviderError("Aparecida taxpayer not found for guide generation");
    }

    const inscricoes = await this.debtService.getInscricoesDoContribuinte(selectedTaxpayer.ccp);
    await this.debtService.atualizaDividaContribuinte(selectedTaxpayer.ccp);
    const reportConfig = await this.debtService.getDadosRelatorioExtratoDivida();
    const debtResponse = await this.debtService.pesquisarDebitos({
      ...selectedTaxpayer,
      inscricao: Array.isArray(inscricoes) ? inscricoes[0] : inscricoes,
      endereco: reportConfig.endereco,
      formato: reportConfig.formatoRelatorio,
      nomeRelatorioOriginal: reportConfig.nomeRelatorio
    });
    const mappedDebts = this.debtMapper.map(debtResponse);
    const selectedDebt = this.findDebt(mappedDebts.debts, input.duam, input.parcela ?? 0);

    if (!selectedDebt) {
      throw new ParserFailureProviderError(`Aparecida DUAM ${input.duam} parcela ${input.parcela ?? 0} not found`);
    }

    const documentMasked = this.guideMapper.maskDocument(input.document);
    return {
      documentMasked,
      documentPathToken: this.guideMapper.maskDocumentForPath(input.document),
      selectedTaxpayer: {
        nome: selectedTaxpayer.nome,
        ccp: selectedTaxpayer.ccp,
        inscricao: Array.isArray(inscricoes) ? inscricoes[0] : inscricoes,
        endereco: reportConfig.endereco,
        formato: reportConfig.formatoRelatorio,
        nomeRelatorioOriginal: reportConfig.nomeRelatorio,
        documentMasked
      },
      selectedDebt: {
        municipalKey: selectedDebt.municipalKey,
        amount: selectedDebt.amount,
        dueDate: selectedDebt.dueDate,
        installment: selectedDebt.installment,
        description: selectedDebt.description,
        type: selectedDebt.type,
        year: selectedDebt.year
      }
    };
  }

  private findDebt(debts: AparecidaMappedDebt[], duam: number, parcela: number) {
    return debts.find((item) =>
      String(item.municipalKey) === String(duam)
      && Number(item.installment ?? 0) === Number(parcela)
    );
  }

  private async searchTaxpayerInBrowser(page: Page, document: string) {
    const selectors = [
      'input[id="62inputText"]',
      'input[ng-model*="cpfCNPJ"]',
      'input[type="text"]'
    ];

    let filled = false;
    for (const selector of selectors) {
      const locator = page.locator(selector).first();
      if (await locator.count()) {
        await locator.fill(document, { timeout: this.timeoutMs });
        filled = true;
        break;
      }
    }

    if (!filled) {
      throw new SelectorBrokenProviderError("Aparecida search document input not found");
    }

    const buttonByRole = page.getByRole("button", { name: /Pesquisar/i }).first();
    if (await buttonByRole.count()) {
      await buttonByRole.click({ timeout: this.timeoutMs });
      return;
    }

    const selector = page.locator("button").filter({ hasText: /Pesquisar/i }).first();
    if (await selector.count()) {
      await selector.click({ timeout: this.timeoutMs });
      return;
    }

    throw new SelectorBrokenProviderError("Aparecida search button not found");
  }

  private async openDebtsInBrowser(page: Page) {
    const selector = page.locator("button").filter({ hasText: /Exibir/i }).first();
    if (await selector.count()) {
      await selector.click({ timeout: this.timeoutMs });
      return;
    }

    throw new SelectorBrokenProviderError("Aparecida show debts button not found");
  }

  private async openDebtPrintPopup(page: Page, duam: number, capture: AparecidaGuideArtifactCapture) {
    const row = page.locator(".ui-grid-render-container-body .ui-grid-row").first();
    if (await row.count()) {
      await row.click({ timeout: this.timeoutMs }).catch(() => undefined);
    }

    const printIconSelectors = [
      'button[title="Imprimir duam"]',
      'button[title*="Imprimir"]',
      '.ui-grid-row button[title*="Imprimir"]',
      '.ui-grid-row .btn-info',
      '.ui-grid-row button:has(i.fa-print)'
    ];

    for (const selector of printIconSelectors) {
      const locator = page.locator(selector).first();
      if (await locator.count()) {
        await locator.click({ force: true, timeout: this.timeoutMs }).catch(async () => {
          await locator.evaluate((element) => {
            (element as HTMLElement).click();
          });
        });
        await page.waitForSelector('md-button[nat="popupInformarDataPagamentoImprimir"]', {
          timeout: this.timeoutMs
        }).catch(() => undefined);
        capture.popupOpened = true;
        return;
      }
    }

    throw new SelectorBrokenProviderError(`Aparecida print button not found for DUAM ${duam}`);
  }

  private async submitPrintAndWaitForArtifact(
    context: BrowserContext,
    page: Page,
    capture: AparecidaGuideArtifactCapture
  ) {
    const popupPromise = context.waitForEvent("page", {
      timeout: this.timeoutMs
    }).catch(() => null);

    const modal = page.locator('div[uib-modal-window].in').last();
    const printButtonSelectors = [
      'button[nat="popupInformarDataPagamentoImprimir"]',
      'md-button[nat="popupInformarDataPagamentoImprimir"]',
      'button:has-text("Imprimir")',
      '[ng-click*="imprimir"]',
      '[id*="imprimir"]',
      '[class*="imprimir"]'
    ];
    const roots = (await modal.count()) ? [modal, page] : [page];
    let printButton: ReturnType<Page["locator"]> | null = null;

    for (const root of roots) {
      for (const selector of printButtonSelectors) {
        const candidate = root.locator(selector).first();
        if (await candidate.count()) {
          printButton = candidate;
          break;
        }
      }

      if (printButton) {
        break;
      }
    }

    if (!printButton) {
      throw new SelectorBrokenProviderError("Aparecida popup opened but print button was not found");
    }

    await printButton.waitFor({
      state: "visible",
      timeout: this.timeoutMs
    }).catch(() => undefined);

    await printButton.click({
      force: true,
      timeout: this.timeoutMs
    }).catch(async () => {
      await printButton.evaluate((element) => {
        (element as HTMLElement).click();
      });
    });
    capture.printButtonClicked = true;
    await page.waitForTimeout(10000);

    const popup = await popupPromise;
    if (popup) {
      await popup.waitForLoadState("domcontentloaded", { timeout: this.timeoutMs }).catch(() => undefined);
      return popup;
    }

    await page.waitForTimeout(3000);
    return null;
  }

  private async captureScreenshot(page: Page, screenshotsDir: string, fileName: string) {
    await page.screenshot({
      path: `${screenshotsDir}/${fileName}`,
      fullPage: true
    }).catch(() => undefined);
  }

  private async ensureStorage(rootDir: string, screenshotsDir: string) {
    await mkdir(rootDir, { recursive: true });
    await mkdir(screenshotsDir, { recursive: true });
  }

  private async tryRenderPdf(page: Page) {
    try {
      const rendered = await page.pdf({
        format: "A4",
        printBackground: true
      });
      return this.guideMapper.isPdfBuffer(Buffer.from(rendered)) ? Buffer.from(rendered) : null;
    } catch {
      return null;
    }
  }

  private resolveHeadlessDefault() {
    return String(process.env.APARECIDA_GUIDE_HEADLESS ?? "true").trim().toLowerCase() !== "false";
  }

  private async gotoWithRetry(page: Page, url: string, capture: AparecidaGuideArtifactCapture) {
    const attempts = Math.max(1, Number(process.env.APARECIDA_GUIDE_NAVIGATION_RETRIES ?? "2"));
    let lastError: unknown;

    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        await page.goto(url, {
          waitUntil: "domcontentloaded",
          timeout: this.timeoutMs
        });
        capture.navigationError = null;
        return;
      } catch (error) {
        lastError = error;
        capture.navigationError = error instanceof Error ? error.message : String(error);
        if (attempt < attempts) {
          await page.waitForTimeout(1500 * attempt).catch(() => undefined);
        }
      }
    }

    throw lastError;
  }

  private async fetchViewerArtifactWithRetry(
    context: BrowserContext,
    originalUrl: string,
    capture: AparecidaGuideArtifactCapture
  ) {
    const attempts = Math.max(1, Number(process.env.APARECIDA_GUIDE_FETCH_RETRIES ?? "2"));
    const cookies = await context.cookies(originalUrl).catch(() => []);
    const cookieHeader = cookies.map((item) => `${item.name}=${item.value}`).join("; ");
    let lastError: string | null = null;

    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        const response = await context.request.get(originalUrl, {
          timeout: this.timeoutMs,
          failOnStatusCode: false,
          headers: {
            ...(cookieHeader ? { cookie: cookieHeader } : {}),
            accept: "application/pdf,text/html,application/xhtml+xml,*/*",
            referer: this.endpoints.CONSULTATION_URL
          }
        });
        if (!response.ok()) {
          lastError = `jasperservlet failed with HTTP ${response.status()}`;
          continue;
        }
        capture.fetchError = null;
        return response;
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
        if (attempt < attempts) {
          await new Promise((resolve) => setTimeout(resolve, 1000 * attempt));
        }
      }
    }

    capture.fetchError = lastError;
    return null;
  }

  private formatIsoDateToBr(isoDate: string) {
    const [year, month, day] = isoDate.split("-");
    return `${day}/${month}/${year}`;
  }

  private parseBrDateToIso(value: string) {
    const match = value.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    if (!match) {
      return null;
    }

    return `${match[3]}-${match[2]}-${match[1]}`;
  }
}
