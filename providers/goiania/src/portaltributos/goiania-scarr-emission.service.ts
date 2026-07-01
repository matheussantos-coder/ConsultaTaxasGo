import { createHash } from "crypto";
import { Buffer } from "node:buffer";
import { Inject, Injectable } from "@nestjs/common";
import {
  BlockedProviderError,
  CONSULTATION_EVIDENCE_TYPES,
  EXECUTION_EVENT_TYPES,
  PROTOCOL_STEP_KINDS,
  PROVIDER_RUNTIME_TOKEN,
  ProviderExecutionContext,
  ProviderRuntimeBridge
} from "@fiscal/shared";
import { Page, Response } from "playwright";
import { GoianiaCaptchaEventsService } from "../captcha/goiania-captcha-events.service";
import { GoianiaEvidenceService } from "../browser/screenshots/goiania-evidence.service";
import { GoianiaNavigationService } from "../browser/navigation/goiania-navigation.service";

@Injectable()
export class GoianiaScarrEmissionService {
  constructor(
    @Inject(PROVIDER_RUNTIME_TOKEN)
    private readonly runtime: ProviderRuntimeBridge,
    private readonly navigation: GoianiaNavigationService,
    private readonly evidence: GoianiaEvidenceService,
    private readonly events: GoianiaCaptchaEventsService
  ) {}

  async emitFirstDuam(
    context: ProviderExecutionContext,
    page: Page,
    metadata: {
      duamKey?: string | null;
      allowRealEmission: boolean;
      allowRealPdfCapture: boolean;
      operationalFingerprintHash?: string | null;
    }
  ) {
    const nativePdfCapture = this.captureNativePdf(page);
    const selectedDebt = await this.navigation.selectFirstEnabledDebt(page);
    if (!selectedDebt) {
      nativePdfCapture.dispose();
      await this.runtime.persistProtocolStep(context, {
        stepKey: "portaltributos-official-duam-skipped-no-eligible-debt",
        stepKind: PROTOCOL_STEP_KINDS.EMISSION,
        sequence: 6,
        requestUrl: page.url(),
        requestMethod: "GET",
        metadata: {
          reason: "NO_ELIGIBLE_DEBT",
          operationalFingerprintHash: metadata.operationalFingerprintHash ?? null
        }
      });
      await this.runtime.emitEvent(context, {
        type: "DUAM_EMISSION_SKIPPED_NO_ELIGIBLE_DEBT",
        level: "WARN",
        message: "DUAM emission skipped because no eligible debt was selectable",
        metadata: {
          operationalFingerprintHash: metadata.operationalFingerprintHash ?? null
        }
      });

      return {
        emissionResult: {
          triggered: false,
          popupDetected: false,
          iframeCountBefore: page.frames().length,
          iframeCountAfter: page.frames().length,
          navigated: false,
          action: null,
          initialUrl: page.url(),
          finalUrl: page.url()
        },
        activePage: page,
        detailResponse: null,
        contentType: await page.evaluate(() => document.contentType || "text/html"),
        selectedDebt: null,
        finalArtifactType: "HTML" as const,
        pdfError: null
      };
    }
    const detailResponsePromise = this.waitForDebtDetailResponse(context, page);
    const cookiesBeforeEmission = this.maskCookies(await page.context().cookies());
    const emissionResult = await this.navigation.triggerFirstEmissionAction(page);
    const activePage = emissionResult.popupDetected
      ? page.context().pages().at(-1) ?? page
      : page;

    await activePage.waitForLoadState("domcontentloaded").catch(() => undefined);
    await activePage.waitForLoadState("networkidle").catch(() => undefined);

    const contentType = await activePage.evaluate(() => document.contentType || "text/html");
    const html = await activePage.content();
    const effectiveDuamKey = metadata.duamKey ?? this.extractDuamKey(activePage.url());
    const popupContext = await activePage.evaluate(() => ({
      referrer: document.referrer || null,
      openerPresent: Boolean(window.opener),
      userAgent: navigator.userAgent
    }));
    const cookiesAfterEmission = this.maskCookies(await activePage.context().cookies());
    await this.evidence.captureScreenshot(
      context,
      activePage,
      CONSULTATION_EVIDENCE_TYPES.SCREENSHOT_PDF,
      "duam-final"
    );
    const nativePdf = await nativePdfCapture.waitForPdf();
    nativePdfCapture.dispose();
    let finalArtifactType: "PDF" | "HTML" = "HTML";
    let pdfError: string | null = null;

    await this.evidence.persistArtifact(context, {
      evidenceType: CONSULTATION_EVIDENCE_TYPES.HTML_DUAM_CAPTURED,
      fileName: `${context.consultationId}-duam-final.html`,
      content: html,
      mimeType: "text/html",
      metadata: {
        finalUrl: activePage.url(),
        duamKey: effectiveDuamKey,
        popupDetected: emissionResult.popupDetected,
        navigated: emissionResult.navigated,
        selectedDebt,
        popupContext,
        originalContentType: contentType,
        operationalFingerprintHash: metadata.operationalFingerprintHash ?? null
      }
    });

    if (nativePdf) {
      const checksum = createHash("sha256").update(nativePdf.buffer).digest("hex");
      await this.evidence.persistArtifact(context, {
        evidenceType: CONSULTATION_EVIDENCE_TYPES.PDF_CAPTURED,
        fileName: `${context.consultationId}-duam-final.pdf`,
        content: nativePdf.buffer,
        mimeType: "application/pdf",
        metadata: {
          finalUrl: activePage.url(),
          duamKey: effectiveDuamKey,
          popupDetected: emissionResult.popupDetected,
          navigated: emissionResult.navigated,
          selectedDebt,
          popupContext,
          checksum,
          source: "native-response",
          responseUrl: nativePdf.responseUrl,
          responseStatus: nativePdf.responseStatus,
          operationalFingerprintHash: metadata.operationalFingerprintHash ?? null
        }
      });
      finalArtifactType = "PDF";
      await this.runtime.persistPdfInterception(context, {
        requestUrl: nativePdf.responseUrl,
        requestMethod: "GET",
        responseStatus: nativePdf.responseStatus,
        contentType: nativePdf.contentType,
        contentLength: nativePdf.buffer.length,
        finalUrl: activePage.url(),
        fileName: `${context.consultationId}-duam-final.pdf`,
        status: "SAVED",
        metadata: {
          duamKey: effectiveDuamKey,
          source: "native-response",
          checksum,
          allowRealEmission: metadata.allowRealEmission,
          allowRealPdfCapture: metadata.allowRealPdfCapture,
          popupDetected: emissionResult.popupDetected,
          navigated: emissionResult.navigated,
          selectedDebt,
          popupContext,
          operationalFingerprintHash: metadata.operationalFingerprintHash ?? null
        }
      });
    } else {
      const generatedPdf = await this.tryGeneratePdfFromHtml(activePage, html);
      if (generatedPdf) {
        const checksum = createHash("sha256").update(generatedPdf).digest("hex");
        await this.evidence.persistArtifact(context, {
          evidenceType: CONSULTATION_EVIDENCE_TYPES.PDF_CAPTURED,
          fileName: `${context.consultationId}-duam-final.pdf`,
          content: generatedPdf,
          mimeType: "application/pdf",
          metadata: {
            finalUrl: activePage.url(),
            duamKey: effectiveDuamKey,
            popupDetected: emissionResult.popupDetected,
            navigated: emissionResult.navigated,
            selectedDebt,
            popupContext,
            checksum,
            source: "html-to-pdf",
            operationalFingerprintHash: metadata.operationalFingerprintHash ?? null
          }
        });
        finalArtifactType = "PDF";
        await this.runtime.persistPdfInterception(context, {
          requestUrl: activePage.url(),
          requestMethod: "GET",
          responseStatus: 200,
          contentType: "application/pdf",
          contentLength: generatedPdf.length,
          finalUrl: activePage.url(),
          fileName: `${context.consultationId}-duam-final.pdf`,
          status: "SAVED",
          metadata: {
            duamKey: effectiveDuamKey,
            source: "html-to-pdf",
            checksum,
            allowRealEmission: metadata.allowRealEmission,
            allowRealPdfCapture: metadata.allowRealPdfCapture,
            popupDetected: emissionResult.popupDetected,
            navigated: emissionResult.navigated,
            selectedDebt,
            popupContext,
            operationalFingerprintHash: metadata.operationalFingerprintHash ?? null
          }
        });
      } else {
        pdfError = "HTML_DUAM_CAPTURED_PDF_GENERATION_FAILED";
        await this.runtime.persistPdfInterception(context, {
          requestUrl: activePage.url(),
          requestMethod: "GET",
          responseStatus: 200,
          contentType,
          finalUrl: activePage.url(),
          fileName: `${context.consultationId}-duam-final.pdf`,
          status: "INTERCEPTED",
          metadata: {
            duamKey: effectiveDuamKey,
            source: "html-to-pdf",
            pdfError,
            allowRealEmission: metadata.allowRealEmission,
            allowRealPdfCapture: metadata.allowRealPdfCapture,
            popupDetected: emissionResult.popupDetected,
            navigated: emissionResult.navigated,
            selectedDebt,
            popupContext,
            operationalFingerprintHash: metadata.operationalFingerprintHash ?? null
          }
        });
        await this.runtime.emitEvent(context, {
          type: EXECUTION_EVENT_TYPES.PDF_INTERCEPTED,
          level: "ERROR",
          message: "DUAM HTML captured but PDF generation failed",
          metadata: {
            duamKey: effectiveDuamKey,
            finalUrl: activePage.url(),
            pdfError,
            operationalFingerprintHash: metadata.operationalFingerprintHash ?? null
          }
        });
      }
    }

    await this.runtime.persistProtocolStep(context, {
      stepKey: "portaltributos-official-duam-popup",
      stepKind: PROTOCOL_STEP_KINDS.EMISSION,
      sequence: 7,
      requestUrl: activePage.url(),
      requestMethod: "GET",
      responseStatus: 200,
      responseHeaders: {
        contentType
      },
      responseBodyPreview: html,
      cookies: {
        beforeEmission: cookiesBeforeEmission,
        afterEmission: cookiesAfterEmission
      },
      metadata: {
        finalUrl: activePage.url(),
        duamKey: effectiveDuamKey,
        popupDetected: emissionResult.popupDetected,
        navigated: emissionResult.navigated,
        selectedDebt,
        popupContext,
        finalArtifactType,
        pdfError,
        operationalFingerprintHash: metadata.operationalFingerprintHash ?? null
      }
    });

    if (finalArtifactType === "PDF") {
      await this.runtime.recordMetric("duam_pdf_capture_total");
      await this.events.pdfCaptured(context, {
        finalUrl: activePage.url(),
        duamKey: effectiveDuamKey,
        operationalFingerprintHash: metadata.operationalFingerprintHash ?? null
      });
    } else {
      await this.runtime.recordMetric("duam_html_capture_total");
      await this.runtime.emitEvent(context, {
        type: EXECUTION_EVENT_TYPES.HTML_DUAM_CAPTURED,
        level: "INFO",
        message: "Final DUAM HTML captured",
        metadata: {
          duamKey: effectiveDuamKey,
          duamKeyPresent: Boolean(effectiveDuamKey),
          finalUrl: activePage.url(),
          selectedDebt,
          popupContext,
          pdfError,
          operationalFingerprintHash: metadata.operationalFingerprintHash ?? null
        }
      });
    }

    const detailResponseOutcome = await detailResponsePromise;
    if (detailResponseOutcome.error && finalArtifactType !== "PDF") {
      throw detailResponseOutcome.error;
    }

    return {
      emissionResult,
      activePage,
      detailResponse: detailResponseOutcome.response,
      contentType,
      selectedDebt,
      finalArtifactType,
      pdfError
    };
  }

  private waitForDebtDetailResponse(context: ProviderExecutionContext, page: Page) {
    const browserContext = page.context();
    const targetUrlPart = "ServiceAPIConsultaDebito";
    const timeoutMs = this.readPositiveNumber(process.env.GOIANIA_DEBT_DETAIL_RESPONSE_TIMEOUT_MS, 30_000);
    const startedAt = Date.now();

    return new Promise<{ response: Response | null; error: Error | null }>((resolve) => {
      let completed = false;
      const timer = setTimeout(() => {
        if (completed) {
          return;
        }

        completed = true;
        browserContext.off("response", handler);
        void this.emitResponseWaitEvent(context, {
          stage: "debt-detail",
          matched: false,
          timeoutMs,
          durationMs: Date.now() - startedAt,
          targetUrlPart,
          error: "RESPONSE_TIMEOUT"
        });
        resolve({
          response: null,
          error: new BlockedProviderError(
            `GOIANIA_DEBT_DETAIL_RESPONSE_TIMEOUT: ${targetUrlPart} not received within ${timeoutMs}ms after emission action`
          )
        });
      }, timeoutMs);

      const handler = (response: Response) => {
        const request = response.request();
        const url = response.url();
        const matched = url.includes(targetUrlPart);
        const relevant = matched || /PortalTributos|ServiceAPI|DataAction|scarr/i.test(url);

        if (relevant) {
          void this.emitResponseWaitEvent(context, {
            stage: "debt-detail",
            matched,
            url,
            method: request.method(),
            status: response.status(),
            resourceType: request.resourceType(),
            contentType: response.headers()["content-type"] ?? null,
            durationMs: Date.now() - startedAt,
            targetUrlPart
          });
        }

        if (!matched || completed) {
          return;
        }

        completed = true;
        clearTimeout(timer);
        browserContext.off("response", handler);
        resolve({
          response,
          error: null
        });
      };

      browserContext.on("response", handler);
    });
  }

  private captureNativePdf(page: Page) {
    type NativePdfCapture = {
      buffer: Buffer;
      contentType: string | null;
      responseUrl: string;
      responseStatus: number;
    };

    let capture: NativePdfCapture | null = null;
    const browserContext = page.context();
    const handler = async (response: Response) => {
      if (capture) {
        return;
      }
      const headers = response.headers();
      const contentType = headers["content-type"] ?? null;
      if (!contentType || !contentType.toLowerCase().includes("pdf")) {
        return;
      }
      try {
        const body = await response.body();
        if (!this.isPdfBuffer(body)) {
          return;
        }
        capture = {
          buffer: Buffer.from(body),
          contentType,
          responseUrl: response.url(),
          responseStatus: response.status()
        };
      } catch {
        // ignore transient response body failures
      }
    };

    browserContext.on("response", handler);

    return {
      waitForPdf: async () => {
        for (let attempt = 0; attempt < 20; attempt += 1) {
          if (capture) {
            return capture;
          }
          await page.waitForTimeout(250).catch(() => undefined);
        }
        return capture;
      },
      dispose: () => {
        browserContext.off("response", handler);
      }
    };
  }

  private async emitResponseWaitEvent(
    context: ProviderExecutionContext,
    metadata: Record<string, unknown>
  ) {
    await this.runtime.emitEvent(context, {
      type: EXECUTION_EVENT_TYPES.PROTOCOL_STEP_CAPTURED,
      level: metadata.error ? "ERROR" : "INFO",
      message: "PortalTributos emission response observed",
      metadata: {
        executionStage: "goiania_emission_response_wait",
        ...metadata
      }
    });
  }

  private async tryGeneratePdfFromHtml(page: Page, html: string) {
    const direct = await this.tryRenderPdf(page);
    if (direct) {
      return direct;
    }

    const offlinePage = await page.context().newPage();
    try {
      await offlinePage.setContent(html, {
        waitUntil: "domcontentloaded"
      });
      return await this.tryRenderPdf(offlinePage);
    } catch {
      return null;
    } finally {
      await offlinePage.close().catch(() => undefined);
    }
  }

  private async tryRenderPdf(page: Page) {
    try {
      const buffer = await page.pdf({
        format: "A4",
        printBackground: true
      });
      return this.isPdfBuffer(buffer) ? Buffer.from(buffer) : null;
    } catch {
      return null;
    }
  }

  private isPdfBuffer(value: Uint8Array | Buffer | null | undefined) {
    if (!value || value.length < 4) {
      return false;
    }
    const header = Buffer.from(value).subarray(0, 4).toString("utf8");
    return header === "%PDF";
  }

  private extractDuamKey(url: string) {
    try {
      const value = new URL(url).searchParams.get("chave");
      return value?.trim() || null;
    } catch {
      return null;
    }
  }

  private maskCookies(cookies: Array<{
    name: string;
    domain: string;
    path: string;
    value: string;
    expires: number;
    httpOnly: boolean;
    secure: boolean;
    sameSite: "Strict" | "Lax" | "None";
  }>) {
    return cookies.map((cookie) => ({
      name: cookie.name,
      domain: cookie.domain,
      path: cookie.path,
      expires: cookie.expires,
      httpOnly: cookie.httpOnly,
      secure: cookie.secure,
      sameSite: cookie.sameSite,
      value: this.maskValue(cookie.value)
    }));
  }

  private maskValue(value: string) {
    if (!value) {
      return "";
    }

    if (value.length <= 8) {
      return "[masked]";
    }

    return `${value.slice(0, 3)}***${value.slice(-3)}`;
  }

  private readPositiveNumber(raw: string | undefined, fallback: number) {
    const value = Number(raw ?? "");
    return Number.isFinite(value) && value > 0 ? value : fallback;
  }
}
