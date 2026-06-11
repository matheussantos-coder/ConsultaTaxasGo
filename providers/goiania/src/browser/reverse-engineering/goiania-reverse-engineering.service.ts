import { createHash } from "crypto";
import { mkdir, readFile } from "fs/promises";
import path from "path";
import {
  BrowserContext,
  Download,
  Page,
  Request,
  Response,
  request as playwrightRequest
} from "playwright";
import { Inject, Injectable } from "@nestjs/common";
import {
  CHECKPOINT_STATUSES,
  CONSULTATION_EVIDENCE_TYPES,
  EXECUTION_EVENT_TYPES,
  NETWORK_TRACE_TYPES,
  PDF_INTERCEPTION_STATUSES,
  PROTOCOL_STEP_KINDS,
  PROVIDER_RUNTIME_TOKEN,
  ProviderExecutionContext,
  ProviderRuntimeBridge,
  REPLAY_STATUSES
} from "@fiscal/shared";
import { GoianiaEvidenceService } from "../screenshots/goiania-evidence.service";
import { GoianiaCaptchaEventsService } from "../../captcha/goiania-captcha-events.service";

interface ReverseEngineeringOptions {
  safeReconMode: boolean;
  safeDownloadMode: boolean;
  safePdfMode: boolean;
  allowCheckpointRelease: boolean;
  enableReplay: boolean;
  artifacts: {
    tracesDir: string;
    harDir: string;
    htmlDir: string;
    harPath: string;
    tracePath: string;
  };
}

interface PendingTrace {
  traceType: keyof typeof NETWORK_TRACE_TYPES;
  requestUrl: string;
  requestMethod: string;
  requestHeaders: Record<string, unknown> | null;
  requestBody: Record<string, unknown> | null;
  metadata: Record<string, unknown>;
}

@Injectable()
export class GoianiaReverseEngineeringService {
  constructor(
    @Inject(PROVIDER_RUNTIME_TOKEN)
    private readonly runtime: ProviderRuntimeBridge,
    private readonly evidenceService: GoianiaEvidenceService,
    private readonly captchaEvents: GoianiaCaptchaEventsService
  ) {}

  resolveOptions(context: ProviderExecutionContext, metadata?: Record<string, unknown>): ReverseEngineeringOptions {
    const storageRoot = process.env.REVERSE_ENGINEERING_STORAGE_ROOT
      ? path.resolve(process.env.REVERSE_ENGINEERING_STORAGE_ROOT)
      : path.resolve(process.cwd(), "storage");
    const providerRoot = path.join(storageRoot, "traces", context.providerCode);
    const harRoot = path.join(storageRoot, "har", context.providerCode);
    const htmlRoot = path.join(storageRoot, "html", context.providerCode);

    return {
      safeReconMode: metadata?.safeReconMode !== false,
      safeDownloadMode: this.resolveBooleanFlag(metadata?.safeDownloadMode, process.env.SAFE_PDF_MODE, true),
      safePdfMode: this.resolveBooleanFlag(metadata?.safePdfMode, process.env.SAFE_PDF_MODE, true),
      allowCheckpointRelease: metadata?.allowCheckpointRelease === true,
      enableReplay: metadata?.enableSafeReplay === true,
      artifacts: {
        tracesDir: providerRoot,
        harDir: harRoot,
        htmlDir: htmlRoot,
        harPath: path.join(harRoot, `${context.consultationId}.har`),
        tracePath: path.join(providerRoot, `${context.consultationId}.zip`)
      }
    };
  }

  async ensureStorage(options: ReverseEngineeringOptions) {
    await Promise.all([
      mkdir(options.artifacts.tracesDir, { recursive: true }),
      mkdir(options.artifacts.harDir, { recursive: true }),
      mkdir(options.artifacts.htmlDir, { recursive: true })
    ]);
  }

  async attach(
    context: ProviderExecutionContext,
    browserContext: BrowserContext,
    page: Page,
    options: ReverseEngineeringOptions
  ) {
    const pendingTraces = new Map<Request, PendingTrace>();
    const capturedResponses = new Map<string, { status: number | null; bodyPreview: string | null }>();
    const monitoredPages = new WeakSet<Page>();
    const hookPage = (trackedPage: Page, source: string) => {
      if (monitoredPages.has(trackedPage)) {
        return;
      }

      monitoredPages.add(trackedPage);

      trackedPage.on("request", async (request) => {
        if (/emitir|imprimir|guia|duam|boleto|pdf/i.test(request.url()) || /emitir|imprimir|guia|duam|boleto/i.test(request.postData() ?? "")) {
          await this.captchaEvents.emissionRequestCaptured(context, {
            requestUrl: request.url(),
            requestMethod: request.method(),
            pageUrl: trackedPage.url(),
            resourceType: request.resourceType()
          });
        }

        pendingTraces.set(request, {
          traceType: this.classifyRequest(request),
          requestUrl: request.url(),
          requestMethod: request.method(),
          requestHeaders: this.maskHeaders(request.headers()),
          requestBody: this.serializeRequestBody(request),
          metadata: {
            resourceType: request.resourceType(),
            isNavigationRequest: request.isNavigationRequest(),
            pageUrl: trackedPage.url(),
            pageSource: source
          }
        });
      });

      trackedPage.on("console", async (message) => {
        const type = message.type();
        if (!["error", "warning"].includes(type)) {
          return;
        }

        await this.runtime.persistProtocolStep(context, {
          stepKey: `console-${Date.now()}`,
          stepKind: PROTOCOL_STEP_KINDS.LANDING,
          sequence: 1,
          requestUrl: trackedPage.url(),
          requestMethod: "GET",
          metadata: {
            pageSource: source,
            consoleType: type,
            consoleText: message.text()
          }
        });
      });

      trackedPage.on("pageerror", async (error) => {
        await this.runtime.persistProtocolStep(context, {
          stepKey: `pageerror-${Date.now()}`,
          stepKind: PROTOCOL_STEP_KINDS.LANDING,
          sequence: 1,
          requestUrl: trackedPage.url(),
          requestMethod: "GET",
          metadata: {
            pageSource: source,
            errorMessage: error.message
          }
        });
      });

      trackedPage.on("popup", async (popup) => {
        await this.runtime.persistPortalMapping(context, {
          routeUrl: popup.url() || trackedPage.url(),
          mappingStage: "popup-detected",
          metadata: {
            source
          }
        });
      });

      trackedPage.on("frameattached", async (frame) => {
        await this.runtime.persistPortalMapping(context, {
          routeUrl: frame.url() || trackedPage.url(),
          mappingStage: "iframe-attached",
          metadata: {
            frameName: frame.name() || null,
            source
          }
        });
      });

      trackedPage.on("download", async (download) => {
        await this.handleDownload(
          context,
          trackedPage,
          download,
          options.safeDownloadMode || options.safePdfMode
        );
      });

      trackedPage.on("response", async (response) => {
      const request = response.request();
      const pending = pendingTraces.get(request);
      if (!pending) {
        return;
      }

      const traceType = this.refineTraceType(pending.traceType, response);
      const bodyPreview = await this.readResponsePreview(response);
      const responseHeaders = this.maskHeaders(response.headers());

      const trace = await this.runtime.persistNetworkTrace(context, {
        traceType,
        requestUrl: pending.requestUrl,
        requestMethod: pending.requestMethod,
        requestHeaders: pending.requestHeaders,
        requestBody: pending.requestBody,
        responseStatus: response.status(),
        responseHeaders,
        responseBodyPreview: bodyPreview,
        metadata: {
          ...pending.metadata,
          redirectedFrom: request.redirectedFrom()?.url() ?? null
        }
      });

      capturedResponses.set(trace.id, {
        status: trace.responseStatus,
        bodyPreview: trace.responseBodyPreview
      });
      pendingTraces.delete(request);

      if (traceType === NETWORK_TRACE_TYPES.DOCUMENT_DOWNLOAD) {
        await this.captchaEvents.pdfEndpointDiscovered(context, {
          requestUrl: pending.requestUrl,
          responseStatus: response.status(),
          finalUrl: response.url(),
          contentType: responseHeaders["content-type"] as string | null ?? null
        });
        await this.runtime.persistProtocolStep(context, {
          stepKey: `download-${Date.now()}`,
          stepKind: PROTOCOL_STEP_KINDS.PDF,
          sequence: 5,
          requestUrl: pending.requestUrl,
          requestMethod: pending.requestMethod,
          requestHeaders: pending.requestHeaders,
          requestBody: pending.requestBody,
          responseStatus: response.status(),
          responseHeaders,
          responseBodyPreview: bodyPreview,
          metadata: {
            safePdfMode: options.safePdfMode
          }
        });
        await this.runtime.persistPdfInterception(context, {
          requestUrl: pending.requestUrl,
          requestMethod: pending.requestMethod,
          responseStatus: response.status(),
          contentType: responseHeaders["content-type"] as string | null ?? null,
          contentLength: responseHeaders["content-length"]
            ? Number(responseHeaders["content-length"])
            : null,
          finalUrl: response.url(),
          status: options.safePdfMode
            ? PDF_INTERCEPTION_STATUSES.BLOCKED
            : PDF_INTERCEPTION_STATUSES.INTERCEPTED,
          requestHeaders: pending.requestHeaders,
          responseHeaders,
          requestBody: pending.requestBody,
          metadata: {
            traceId: trace.id
          }
        });
        await this.registerCheckpoint(context, page, "before-download", {
          requestUrl: pending.requestUrl,
          responseStatus: response.status()
        });
        await this.registerCheckpoint(context, page, "before-pdf", {
          requestUrl: pending.requestUrl,
          responseStatus: response.status()
        });
        await this.captchaEvents.pdfDownloadStarted(context, {
          requestUrl: pending.requestUrl,
          finalUrl: response.url()
        });
        if (!options.safePdfMode) {
          const pdfBuffer = await this.tryReadBinaryBody(response);
          if (pdfBuffer) {
            const checksum = createHash("sha256").update(pdfBuffer).digest("hex");
            await this.evidenceService.persistArtifact(context, {
              evidenceType: CONSULTATION_EVIDENCE_TYPES.PDF_CAPTURED,
              fileName: `${context.consultationId}-captured.pdf`,
              content: pdfBuffer,
              mimeType: "application/pdf",
              metadata: {
                traceId: trace.id,
                requestUrl: pending.requestUrl,
                checksum
              }
            });
            await this.runtime.persistPdfInterception(context, {
              requestUrl: pending.requestUrl,
              requestMethod: pending.requestMethod,
              responseStatus: response.status(),
              contentType: responseHeaders["content-type"] as string | null ?? null,
              contentLength: pdfBuffer.length,
              finalUrl: response.url(),
              fileName: `${context.consultationId}-captured.pdf`,
              status: PDF_INTERCEPTION_STATUSES.SAVED,
              requestHeaders: pending.requestHeaders,
              responseHeaders,
              requestBody: pending.requestBody,
              metadata: {
                traceId: trace.id,
                checksum
              }
            });
            await this.registerCheckpoint(context, page, "after-pdf-download", {
              requestUrl: pending.requestUrl,
              checksum
            });
            await this.registerCheckpoint(context, page, "after-pdf", {
              requestUrl: pending.requestUrl,
              checksum
            });
            await this.captchaEvents.pdfCaptured(context, {
              requestUrl: pending.requestUrl,
              finalUrl: response.url(),
              checksum
            });
            await this.captchaEvents.pdfDownloadCompleted(context, {
              requestUrl: pending.requestUrl,
              finalUrl: response.url(),
              checksum
            });
          }
        }
        await this.runtime.emitEvent(context, {
          type: EXECUTION_EVENT_TYPES.DOWNLOAD_INTERCEPTED,
          level: "WARN",
          message: "Download endpoint identified during safe recon",
          metadata: {
            requestUrl: pending.requestUrl,
            responseStatus: response.status()
          }
        });
      }
      });

      trackedPage.on("requestfailed", async (request) => {
      const pending = pendingTraces.get(request);
      if (!pending) {
        return;
      }

      await this.runtime.persistNetworkTrace(context, {
        traceType: pending.traceType,
        requestUrl: pending.requestUrl,
        requestMethod: pending.requestMethod,
        requestHeaders: pending.requestHeaders,
        requestBody: pending.requestBody,
        responseStatus: null,
        responseHeaders: null,
        responseBodyPreview: null,
        metadata: {
          ...pending.metadata,
          failureText: request.failure()?.errorText ?? "unknown"
        }
      });
      if (pending.requestUrl.includes("ConsultaDatasPagamentoDuam")) {
        await this.runtime.persistProtocolStep(context, {
          stepKey: "due-date-request-failed",
          stepKind: PROTOCOL_STEP_KINDS.DUE_DATE_SERVICE,
          sequence: 2,
          requestUrl: pending.requestUrl,
          requestMethod: pending.requestMethod,
          requestHeaders: pending.requestHeaders,
          requestBody: pending.requestBody,
          metadata: {
            failureText: request.failure()?.errorText ?? "unknown"
          }
        });
      }
      pendingTraces.delete(request);
      });
    };

    hookPage(page, "primary");
    browserContext.on("page", (trackedPage) => {
      hookPage(trackedPage, "context-page");
    });

    return {
      async finalize() {
        return capturedResponses;
      }
    };
  }

  async capturePortalMapping(
    context: ProviderExecutionContext,
    browserContext: BrowserContext,
    page: Page,
    stage: string,
    extraMetadata?: Record<string, unknown>
  ) {
    const mapping = await page.evaluate(() => {
      const forms = Array.from(document.forms).map((form) => ({
        name: form.getAttribute("name"),
        id: form.getAttribute("id"),
        method: form.getAttribute("method"),
        action: form.getAttribute("action"),
        inputs: Array.from(form.querySelectorAll("input,select,textarea")).map((field) => ({
          name: field.getAttribute("name"),
          id: field.getAttribute("id"),
          type: field.getAttribute("type") ?? field.tagName.toLowerCase(),
          value: (field as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement).value
        }))
      }));

      const hiddenFields = Array.from(
        document.querySelectorAll('input[type="hidden"], textarea[name="g-recaptcha-response"]')
      ).map((field) => ({
        name: field.getAttribute("name"),
        id: field.getAttribute("id"),
        value: (field as HTMLInputElement | HTMLTextAreaElement).value
      }));

      const scripts = Array.from(document.scripts).map((script) => ({
        src: script.src || null,
        async: script.async,
        defer: script.defer,
        textPreview: (script.textContent ?? "").slice(0, 240)
      }));

      return {
        routeUrl: window.location.href,
        pageTitle: document.title || null,
        forms,
        hiddenFields,
        scripts
      };
    });
    const cookies = await browserContext.cookies();

    return this.runtime.persistPortalMapping(context, {
      routeUrl: mapping.routeUrl,
      pageTitle: mapping.pageTitle,
      mappingStage: stage,
      forms: { items: mapping.forms },
      hiddenFields: {
        items: mapping.hiddenFields,
        aspNetStateFields: mapping.hiddenFields.filter((field) =>
          ["__VIEWSTATE", "__EVENTVALIDATION", "__EVENTTARGET"].includes(String(field.name ?? ""))
        )
      },
      cookies: {
        items: cookies.map((cookie) => ({
          name: cookie.name,
          domain: cookie.domain,
          path: cookie.path,
          expires: cookie.expires,
          httpOnly: cookie.httpOnly,
          secure: cookie.secure,
          sameSite: cookie.sameSite,
          value: this.maskString(cookie.value)
        }))
      },
      scripts: { items: mapping.scripts },
      metadata: extraMetadata
    });
  }

  async captureReconSnapshot(
    context: ProviderExecutionContext,
    page: Page,
    stage: string,
    extraMetadata?: Record<string, unknown>
  ) {
    await this.evidenceService.captureReconSnapshot(context, page, stage);
    if (extraMetadata) {
      await this.runtime.persistPortalMapping(context, {
        routeUrl: page.url(),
        pageTitle: await page.title(),
        mappingStage: `${stage}-metadata`,
        metadata: extraMetadata
      });
    }
  }

  async analyzeCaptcha(context: ProviderExecutionContext, page: Page) {
    const analysis = await page.evaluate(() => {
      const container = document.querySelector(".g-recaptcha,[data-sitekey]");
      const siteKey = container?.getAttribute("data-sitekey") ?? null;
      const scripts = Array.from(document.scripts)
        .map((script) => script.src)
        .filter((src) => /recaptcha|captcha/i.test(src));
      const callbacks = Array.from(document.querySelectorAll("[data-callback]")).map((node) =>
        node.getAttribute("data-callback")
      );

      return {
        detected: Boolean(container),
        type: siteKey ? "GOOGLE_RECAPTCHA" : "UNKNOWN",
        siteKey,
        scripts,
        callbacks,
        hasResponseField: Boolean(document.querySelector('textarea[name="g-recaptcha-response"]'))
      };
    });

    if (analysis.detected) {
      await this.runtime.emitEvent(context, {
        type: EXECUTION_EVENT_TYPES.CAPTCHA_DETECTED,
        level: "WARN",
        message: "Captcha surface mapped during safe recon",
        metadata: analysis
      });
    }

    return analysis;
  }

  async registerCheckpoint(
    context: ProviderExecutionContext,
    page: Page,
    stage: string,
    payload: Record<string, unknown>
  ) {
    await this.evidenceService.captureReconSnapshot(context, page, stage);
    return this.runtime.upsertCheckpointState(context, {
      checkpointKey: `${stage}-${createHash("md5").update(JSON.stringify(payload)).digest("hex").slice(0, 10)}`,
      stage,
      status: CHECKPOINT_STATUSES.PENDING,
      payload
    });
  }

  async evaluatePotentialBypass(
    context: ProviderExecutionContext,
    input: {
      captchaDetected: boolean;
      mappings: Array<{ routeUrl: string; hiddenFields: Record<string, unknown> | null }>;
      replays: Array<{ status: string; requestUrl: string; responseStatus: number | null }>;
    }
  ) {
    const hasLegacyAsp = input.mappings.some((mapping) => mapping.routeUrl.toLowerCase().includes(".asp"));
    const successfulReplay = input.replays.some((replay) => replay.status === REPLAY_STATUSES.SUCCESS);
    const potentialBypass = hasLegacyAsp && successfulReplay && !input.captchaDetected;

    if (potentialBypass) {
      await this.runtime.emitEvent(context, {
        type: EXECUTION_EVENT_TYPES.POTENTIAL_BYPASS_DETECTED,
        level: "WARN",
        message: "Heuristic detected possible direct endpoint or replay viability",
        metadata: {
          hasLegacyAsp,
          successfulReplay
        }
      });
    }
  }

  async runControlledReplay(
    context: ProviderExecutionContext,
    trace: {
      traceId: string;
      requestUrl: string;
      requestMethod: string;
      requestHeaders: Record<string, unknown> | null;
      requestBody: Record<string, unknown> | null;
      traceType: string;
    },
    options: ReverseEngineeringOptions
  ) {
    if (!options.enableReplay || trace.requestMethod !== "GET") {
      return this.runtime.persistReplayAttempt(context, {
        traceId: trace.traceId,
        requestUrl: trace.requestUrl,
        requestMethod: trace.requestMethod,
        requestHeaders: trace.requestHeaders,
        requestBody: trace.requestBody,
        status: REPLAY_STATUSES.SKIPPED,
        metadata: {
          reason: options.enableReplay ? "Only GET replays are allowed" : "Replay disabled"
        }
      });
    }

    const requestContext = await playwrightRequest.newContext({
      ignoreHTTPSErrors: true
    });

    try {
      const response = await requestContext.get(trace.requestUrl, {
        headers: this.sanitizeReplayHeaders(trace.requestHeaders)
      });
      const bodyPreview = (await response.text()).slice(0, 1200);

      return this.runtime.persistReplayAttempt(context, {
        traceId: trace.traceId,
        requestUrl: trace.requestUrl,
        requestMethod: trace.requestMethod,
        requestHeaders: trace.requestHeaders,
        requestBody: trace.requestBody,
        responseStatus: response.status(),
        responseBodyPreview: bodyPreview,
        status: REPLAY_STATUSES.SUCCESS,
        metadata: {
          traceType: trace.traceType,
          safeReconMode: options.safeReconMode
        }
      });
    } catch (error) {
      return this.runtime.persistReplayAttempt(context, {
        traceId: trace.traceId,
        requestUrl: trace.requestUrl,
        requestMethod: trace.requestMethod,
        requestHeaders: trace.requestHeaders,
        requestBody: trace.requestBody,
        status: REPLAY_STATUSES.FAILED,
        metadata: {
          reason: error instanceof Error ? error.message : "Unknown replay failure"
        }
      });
    } finally {
      await requestContext.dispose();
    }
  }

  async persistBrowserArtifacts(context: ProviderExecutionContext, options: ReverseEngineeringOptions) {
    const artifacts = [
      {
        filePath: options.artifacts.harPath,
        evidenceType: CONSULTATION_EVIDENCE_TYPES.HAR_EXPORT,
        mimeType: "application/json"
      },
      {
        filePath: options.artifacts.tracePath,
        evidenceType: CONSULTATION_EVIDENCE_TYPES.TRACE_EXPORT,
        mimeType: "application/zip"
      }
    ];

    for (const artifact of artifacts) {
      try {
        const content = await readFile(artifact.filePath);
        await this.evidenceService.persistArtifact(context, {
          evidenceType: artifact.evidenceType,
          fileName: path.basename(artifact.filePath),
          content,
          mimeType: artifact.mimeType,
          metadata: {
            stage: "reverse-engineering-export"
          }
        });
      } catch {
        continue;
      }
    }
  }

  private async handleDownload(
    context: ProviderExecutionContext,
    page: Page,
    download: Download,
    safeDownloadMode: boolean
  ) {
    const url = download.url();

    await this.captchaEvents.pdfEndpointDiscovered(context, {
      requestUrl: url,
      finalUrl: url,
      source: "download-event",
      suggestedFileName: download.suggestedFilename()
    });
    await this.captchaEvents.pdfDownloadStarted(context, {
      requestUrl: url,
      finalUrl: url,
      source: "download-event",
      suggestedFileName: download.suggestedFilename()
    });
    await this.runtime.emitEvent(context, {
      type: EXECUTION_EVENT_TYPES.PDF_INTERCEPTED,
      level: "WARN",
      message: "Playwright download intercepted",
      metadata: {
        url,
        suggestedFileName: download.suggestedFilename(),
        safeDownloadMode
      }
    });

    await this.registerCheckpoint(context, page, "before-download", {
      url,
      suggestedFileName: download.suggestedFilename(),
      safeDownloadMode
    });
    await this.registerCheckpoint(context, page, "before-pdf", {
      url,
      suggestedFileName: download.suggestedFilename(),
      safeDownloadMode
    });

    await this.runtime.persistPdfInterception(context, {
      requestUrl: url,
      requestMethod: "GET",
      fileName: download.suggestedFilename(),
      finalUrl: url,
      status: safeDownloadMode
        ? PDF_INTERCEPTION_STATUSES.BLOCKED
        : PDF_INTERCEPTION_STATUSES.INTERCEPTED,
      metadata: {
        source: "download-event"
      }
    });

    if (safeDownloadMode) {
      if ("cancel" in download) {
        await download.cancel();
      }
      return;
    }

    const buffer = await this.readDownloadBuffer(download);
    if (!buffer) {
      return;
    }

    const checksum = createHash("sha256").update(buffer).digest("hex");
    await this.evidenceService.persistArtifact(context, {
      evidenceType: CONSULTATION_EVIDENCE_TYPES.PDF_CAPTURED,
      fileName: download.suggestedFilename() || `${context.consultationId}-download.pdf`,
      content: buffer,
      mimeType: "application/pdf",
      metadata: {
        source: "download-event",
        checksum
      }
    });
    await this.evidenceService.captureScreenshot(
      context,
      page,
      CONSULTATION_EVIDENCE_TYPES.SCREENSHOT_PDF,
      "pdf"
    );
    await this.runtime.persistPdfInterception(context, {
      requestUrl: url,
      requestMethod: "GET",
      fileName: download.suggestedFilename(),
      finalUrl: url,
      status: PDF_INTERCEPTION_STATUSES.SAVED,
      contentLength: buffer.length,
      metadata: {
        source: "download-event",
        checksum
      }
    });
    await this.registerCheckpoint(context, page, "after-pdf-download", {
      url,
      checksum,
      suggestedFileName: download.suggestedFilename()
    });
    await this.registerCheckpoint(context, page, "after-pdf", {
      url,
      checksum,
      suggestedFileName: download.suggestedFilename()
    });
    await this.captchaEvents.pdfCaptured(context, {
      requestUrl: url,
      finalUrl: url,
      checksum,
      source: "download-event"
    });
    await this.captchaEvents.pdfDownloadCompleted(context, {
      requestUrl: url,
      finalUrl: url,
      checksum,
      source: "download-event"
    });
  }

  private classifyRequest(request: Request): keyof typeof NETWORK_TRACE_TYPES {
    const url = request.url().toLowerCase();
    const resourceType = request.resourceType();

    if (url.includes("recaptcha") || url.includes("captcha") || request.postData()?.includes("g-recaptcha-response")) {
      return NETWORK_TRACE_TYPES.CAPTCHA;
    }

    if (url.endsWith(".pdf") || url.includes("download")) {
      return NETWORK_TRACE_TYPES.DOCUMENT_DOWNLOAD;
    }

    if (resourceType === "xhr") {
      return NETWORK_TRACE_TYPES.XHR;
    }

    if (resourceType === "fetch") {
      return NETWORK_TRACE_TYPES.FETCH;
    }

    if (["image", "font", "stylesheet", "script"].includes(resourceType)) {
      return NETWORK_TRACE_TYPES.STATIC_RESOURCE;
    }

    if (url.includes(".asp")) {
      return NETWORK_TRACE_TYPES.LEGACY_ASP;
    }

    if (request.method() === "POST" && request.isNavigationRequest()) {
      return NETWORK_TRACE_TYPES.FORM_SUBMIT;
    }

    return NETWORK_TRACE_TYPES.PAGE_NAVIGATION;
  }

  private refineTraceType(
    current: keyof typeof NETWORK_TRACE_TYPES,
    response: Response
  ): keyof typeof NETWORK_TRACE_TYPES {
    const headers = response.headers();
    const disposition = headers["content-disposition"] ?? "";
    const contentType = headers["content-type"] ?? "";

    if (response.status() >= 300 && response.status() < 400) {
      return NETWORK_TRACE_TYPES.REDIRECT;
    }

    if (
      /attachment/i.test(disposition) ||
      /application\/pdf/i.test(contentType) ||
      response.url().toLowerCase().includes("download")
    ) {
      return NETWORK_TRACE_TYPES.DOCUMENT_DOWNLOAD;
    }

    return current;
  }

  private serializeRequestBody(request: Request) {
    const postData = request.postData();
    if (!postData) {
      return null;
    }

    const contentType = request.headers()["content-type"] ?? "";
    if (/application\/x-www-form-urlencoded/i.test(contentType)) {
      const parsed = Object.fromEntries(new URLSearchParams(postData).entries());
      return {
        contentType,
        raw: postData,
        maskedRaw: this.maskFormUrlEncoded(postData),
        parsed,
        maskedParsed: this.maskBodyFields(parsed)
      };
    }

    try {
      const parsed = request.postDataJSON() as Record<string, unknown>;
      return {
        contentType,
        parsed,
        maskedParsed: this.maskBodyFields(parsed)
      };
    } catch {
      return {
        contentType,
        raw: postData.slice(0, 1200),
        maskedRaw: this.maskString(postData.slice(0, 1200))
      };
    }
  }

  private async readResponsePreview(response: Response) {
    const headers = response.headers();
    const contentType = headers["content-type"] ?? "";
    if (!/json|text|html|javascript|xml/i.test(contentType)) {
      return null;
    }

    try {
      return (await response.text()).slice(0, 1200);
    } catch {
      return null;
    }
  }

  private async tryReadBinaryBody(response: Response) {
    const headers = response.headers();
    const contentType = headers["content-type"] ?? "";
    if (!/application\/pdf/i.test(contentType)) {
      return null;
    }

    try {
      return await response.body();
    } catch {
      return null;
    }
  }

  private async readDownloadBuffer(download: Download) {
    try {
      const stream = await download.createReadStream();
      if (!stream) {
        return null;
      }

      const chunks: Buffer[] = [];
      for await (const chunk of stream) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      return Buffer.concat(chunks);
    } catch {
      return null;
    }
  }

  private maskHeaders(headers: Record<string, string>) {
    return Object.fromEntries(
      Object.entries(headers).map(([key, value]) => [
        key,
        /cookie|authorization|token|session/i.test(key) ? this.maskString(value) : value
      ])
    );
  }

  private sanitizeReplayHeaders(headers: Record<string, unknown> | null) {
    if (!headers) {
      return undefined;
    }

    return Object.fromEntries(
      Object.entries(headers).filter(([key]) => !/cookie|authorization|content-length/i.test(key))
    ) as Record<string, string>;
  }

  private maskString(value: string) {
    if (value.length <= 8) {
      return "********";
    }

    return `${value.slice(0, 3)}***${value.slice(-3)}`;
  }

  private maskFormUrlEncoded(payload: string) {
    const params = new URLSearchParams(payload);
    for (const [key, value] of params.entries()) {
      if (/cookie|authorization|token|session|captcha|recaptcha/i.test(key)) {
        params.set(key, this.maskString(value));
      }
    }

    return params.toString();
  }

  private maskBodyFields(payload: Record<string, unknown>) {
    return Object.fromEntries(
      Object.entries(payload).map(([key, value]) => {
        if (typeof value === "string" && /cookie|authorization|token|session|captcha|recaptcha/i.test(key)) {
          return [key, this.maskString(value)];
        }

        return [key, value];
      })
    );
  }

  private resolveBooleanFlag(
    metadataValue: unknown,
    envValue: string | undefined,
    fallback: boolean
  ) {
    if (typeof metadataValue === "boolean") {
      return metadataValue;
    }

    if (typeof envValue === "string" && envValue.trim()) {
      return envValue.trim().toLowerCase() === "true";
    }

    return fallback;
  }
}
