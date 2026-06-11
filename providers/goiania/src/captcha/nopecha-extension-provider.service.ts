import { existsSync } from "fs";
import { rm } from "fs/promises";
import { performance } from "perf_hooks";
import path from "path";
import { Injectable } from "@nestjs/common";
import { CAPTCHA_PROVIDER_IDS, ProviderExecutionContext } from "@fiscal/shared";
import { PlaywrightBrowserService } from "../browser/playwright-browser.service";
import { GoianiaCaptchaEventsService } from "./goiania-captcha-events.service";
import {
  CaptchaProvider,
  CaptchaProviderError,
  CaptchaProviderExecutionOptions,
  CaptchaProviderSolveResult,
  CaptchaSolveRecaptchaInput
} from "./captcha-provider.interface";

@Injectable()
export class NopechaExtensionProviderService implements CaptchaProvider {
  readonly id = CAPTCHA_PROVIDER_IDS.NOPECHA_EXTENSION;

  constructor(
    private readonly browserService: PlaywrightBrowserService,
    private readonly events: GoianiaCaptchaEventsService
  ) {}

  isConfigured() {
    const extensionPath = process.env.NOPECHA_EXTENSION_PATH?.trim();
    return Boolean(extensionPath && existsSync(path.resolve(extensionPath)));
  }

  async solveRecaptcha(
    context: ProviderExecutionContext,
    input: CaptchaSolveRecaptchaInput,
    options: CaptchaProviderExecutionOptions
  ): Promise<CaptchaProviderSolveResult> {
    const extensionPath = process.env.NOPECHA_EXTENSION_PATH?.trim();

    if (!extensionPath) {
      await this.events.nopechaExtensionNotFound(context, {
        provider: this.id,
        reason: "NOPECHA_EXTENSION_PATH_MISSING"
      });
      throw new CaptchaProviderError("NOPECHA_EXTENSION_PATH nao configurado", {
        provider: this.id,
        category: "PROVIDER_UNAVAILABLE",
        retryable: true,
        solveStatus: "FAILED",
        metadata: {
          reason: "NOPECHA_EXTENSION_PATH_MISSING"
        }
      });
    }

    const resolvedExtensionPath = path.resolve(extensionPath);
    if (!existsSync(resolvedExtensionPath)) {
      await this.events.nopechaExtensionNotFound(context, {
        provider: this.id,
        extensionPath: resolvedExtensionPath
      });
      throw new CaptchaProviderError("NOPECHA_EXTENSION_NOT_FOUND", {
        provider: this.id,
        category: "PROVIDER_UNAVAILABLE",
        retryable: true,
        solveStatus: "FAILED",
        metadata: {
          extensionPath: resolvedExtensionPath
        }
      });
    }

    const timeoutMs = this.readPositiveNumber(
      process.env.NOPECHA_EXTENSION_TIMEOUT_MS,
      options.timeoutMs || 180_000
    );
    const userDataDirRoot = process.env.NOPECHA_EXTENSION_USER_DATA_DIR?.trim()
      ? path.resolve(process.env.NOPECHA_EXTENSION_USER_DATA_DIR.trim())
      : path.resolve(process.cwd(), "storage", "browser-profiles", "nopecha");
    const userDataDir = path.join(userDataDirRoot, context.consultationId);
    const startedAt = performance.now();

    await this.events.nopechaExtensionStarted(context, {
      provider: this.id,
      extensionPath: resolvedExtensionPath,
      userDataDir,
      timeoutMs
    });

    let launchedPage:
      | Awaited<ReturnType<PlaywrightBrowserService["newExtensionPage"]>>
      | null = null;

    try {
      launchedPage = await this.browserService.newExtensionPage(undefined, undefined, {
        headless: false,
        viewport: {
          width: 1440,
          height: 960
        },
        extensionPath: resolvedExtensionPath,
        userDataDir
      });

      const { context: browserContext, page } = launchedPage;
      await this.waitForExtensionBoot(browserContext, timeoutMs);
      await this.events.nopechaExtensionReady(context, {
        provider: this.id,
        extensionPath: resolvedExtensionPath,
        serviceWorkers: browserContext.serviceWorkers().length
      });

      await page.goto(input.pageUrl, {
        waitUntil: "domcontentloaded"
      });
      await page.bringToFront().catch(() => undefined);

      const initialToken = await this.readTokenState(page);
      const tokenState = await this.waitForToken(page, timeoutMs, initialToken.token);
      const latencyMs = Math.round(performance.now() - startedAt);

      await this.events.nopechaExtensionTokenDetected(context, {
        provider: this.id,
        latencyMs,
        tokenLength: tokenState.token.length,
        detectionSource: tokenState.source
      });

      return {
        provider: this.id,
        requestId: `ext-${context.consultationId.slice(0, 12)}`,
        token: tokenState.token,
        latencyMs,
        pollingCount: tokenState.pollingCount,
        retriesUsed: 1,
        solveStatus: "TOKEN_RECEIVED",
        metadata: {
          extensionPath: resolvedExtensionPath,
          userDataDir,
          detectionSource: tokenState.source,
          tokenMetadata: {
            length: tokenState.token.length
          }
        }
      };
    } catch (error) {
      const latencyMs = Math.round(performance.now() - startedAt);
      if (error instanceof CaptchaProviderError) {
        if (error.category === "TIMEOUT") {
          await this.events.nopechaExtensionTimeout(context, {
            provider: this.id,
            latencyMs
          });
        } else {
          await this.events.nopechaExtensionFailed(context, {
            provider: this.id,
            latencyMs,
            category: error.category
          });
        }
        throw error;
      }

      const message = error instanceof Error ? error.message : "UNKNOWN";
      const timeout = /timeout/i.test(message);
      if (timeout) {
        await this.events.nopechaExtensionTimeout(context, {
          provider: this.id,
          latencyMs
        });
      } else {
        await this.events.nopechaExtensionFailed(context, {
          provider: this.id,
          latencyMs,
          reason: message
        });
      }
      throw new CaptchaProviderError(`NopeCHA extension failure: ${message}`, {
        provider: this.id,
        category: timeout ? "TIMEOUT" : "UNKNOWN",
        retryable: true,
        latencyMs,
        solveStatus: timeout ? "TIMEOUT" : "FAILED"
      });
    } finally {
      if (launchedPage) {
        await launchedPage.finalizeArtifacts().catch(() => undefined);
        await launchedPage.context.close().catch(() => undefined);
      }
      await rm(userDataDir, {
        recursive: true,
        force: true
      }).catch(() => undefined);
    }
  }

  private async waitForExtensionBoot(
    browserContext: Awaited<ReturnType<PlaywrightBrowserService["newExtensionPage"]>>["context"],
    timeoutMs: number
  ) {
    const deadline = Date.now() + Math.min(timeoutMs, 15_000);
    while (Date.now() < deadline) {
      if (browserContext.serviceWorkers().length > 0) {
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }

  private async readTokenState(page: Awaited<ReturnType<PlaywrightBrowserService["newExtensionPage"]>>["page"]) {
    return page.evaluate(() => {
      const textarea = document.querySelector('[name="g-recaptcha-response"]') as HTMLTextAreaElement | null;
      const textareaToken = textarea?.value?.trim() ?? "";
      const grecaptchaToken =
        typeof window !== "undefined" &&
        typeof (window as Window & { grecaptcha?: { getResponse?: () => string } }).grecaptcha?.getResponse === "function"
          ? ((window as Window & { grecaptcha?: { getResponse?: () => string } }).grecaptcha?.getResponse?.() ?? "").trim()
          : "";
      const token = grecaptchaToken || textareaToken;

      return {
        token,
        source: grecaptchaToken ? "grecaptcha.getResponse" : "textarea"
      };
    });
  }

  private async waitForToken(
    page: Awaited<ReturnType<PlaywrightBrowserService["newExtensionPage"]>>["page"],
    timeoutMs: number,
    initialToken: string
  ) {
    const pollingIntervalMs = 1000;
    const maxPolls = Math.max(1, Math.ceil(timeoutMs / pollingIntervalMs));
    let pollingCount = 0;

    while (pollingCount < maxPolls) {
      pollingCount += 1;
      const state = await this.readTokenState(page);
      if (state.token && state.token.length >= 32 && state.token !== initialToken) {
        return {
          ...state,
          pollingCount
        };
      }
      await page.waitForTimeout(pollingIntervalMs).catch(() => undefined);
    }

    throw new CaptchaProviderError("NOPECHA_EXTENSION_TIMEOUT", {
      provider: this.id,
      category: "TIMEOUT",
      retryable: true,
      pollingCount: maxPolls,
      solveStatus: "TIMEOUT"
    });
  }

  private readPositiveNumber(value: string | undefined, fallback: number) {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
  }
}
