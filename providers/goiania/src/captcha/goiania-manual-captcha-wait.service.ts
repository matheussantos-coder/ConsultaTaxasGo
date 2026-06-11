import { Page } from "playwright";
import { Injectable } from "@nestjs/common";
import {
  CONSULTATION_STATUSES,
  ProviderExecutionContext,
  ProviderRuntimeBridge,
  TimeoutProviderError
} from "@fiscal/shared";
import { GoianiaCaptchaEventsService } from "./goiania-captcha-events.service";
import { GoianiaEvidenceService } from "../browser/screenshots/goiania-evidence.service";
import { GoianiaCaptchaModeService } from "./goiania-captcha-mode.service";

export interface ManualCaptchaWaitResult {
  token: string;
  detectedAt: string;
  waitMs: number;
  source: "TEXTAREA" | "GRECAPTCHA";
}

@Injectable()
export class GoianiaManualCaptchaWaitService {
  constructor(
    private readonly captchaEvents: GoianiaCaptchaEventsService,
    private readonly evidenceService: GoianiaEvidenceService,
    private readonly captchaMode: GoianiaCaptchaModeService
  ) {}

  resolveMode() {
    return this.captchaMode.resolveMode();
  }

  manualTimeoutMs() {
    return this.captchaMode.manualTimeoutMs();
  }

  async waitForManualCaptcha(
    context: ProviderExecutionContext,
    page: Page,
    metadata?: Record<string, unknown>
  ): Promise<ManualCaptchaWaitResult> {
    const timeoutMs = this.manualTimeoutMs();
    const startedAt = Date.now();

    await this.captchaEvents.manualCaptchaRequired(context, {
      timeoutMs,
      ...metadata
    });
    await this.captchaEvents.manualCaptchaWaitStarted(context, {
      timeoutMs,
      ...metadata
    });
    await this.evidenceService.captureReconSnapshot(context, page, "before-manual-captcha");

    try {
      const result = await page.waitForFunction(
        () => {
          const textarea = document.querySelector('textarea[name="g-recaptcha-response"]') as HTMLTextAreaElement | null;
          const textareaValue = textarea?.value?.trim() ?? "";
          const grecaptchaValue =
            typeof window !== "undefined" &&
            "grecaptcha" in window &&
            typeof (window as Window & { grecaptcha?: { getResponse?: () => string } }).grecaptcha?.getResponse === "function"
              ? ((window as Window & { grecaptcha?: { getResponse?: () => string } }).grecaptcha?.getResponse?.() ?? "").trim()
              : "";

          const token = textareaValue || grecaptchaValue;
          if (!token || token.length < 20) {
            return null;
          }

          return {
            token,
            source: textareaValue ? "TEXTAREA" : "GRECAPTCHA"
          };
        },
        undefined,
        {
          timeout: timeoutMs,
          polling: 1000
        }
      );

      const value = await result.jsonValue();
      const waitMs = Date.now() - startedAt;
      const payload = {
        token: String((value as { token: string }).token),
        detectedAt: new Date().toISOString(),
        waitMs,
        source: (value as { source: "TEXTAREA" | "GRECAPTCHA" }).source
      };

      await this.captchaEvents.manualCaptchaDetected(context, {
        source: payload.source,
        waitMs
      });
      await this.captchaEvents.manualCaptchaCompleted(context, {
        source: payload.source,
        waitMs
      });

      return payload;
    } catch (error) {
      const waitMs = Date.now() - startedAt;
      await this.captchaEvents.manualCaptchaTimeout(context, {
        timeoutMs,
        waitMs
      });
      throw new TimeoutProviderError(
        error instanceof Error
          ? `Timeout aguardando captcha manual: ${error.message}`
          : "Timeout aguardando captcha manual"
      );
    }
  }

  async markWaitingStatus(
    context: ProviderExecutionContext,
    runtime: ProviderRuntimeBridge,
    metadata?: Record<string, unknown>
  ) {
    await runtime.updateConsultationStatus(context, {
      status: CONSULTATION_STATUSES.WAITING_FOR_MANUAL_CAPTCHA,
      metadata
    });
  }
}
