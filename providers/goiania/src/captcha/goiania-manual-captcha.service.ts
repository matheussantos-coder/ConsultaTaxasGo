import { Injectable } from "@nestjs/common";
import { Page } from "playwright";
import { ProviderExecutionContext, ProviderRuntimeBridge } from "@fiscal/shared";
import { GoianiaManualCaptchaWaitService } from "./goiania-manual-captcha-wait.service";

@Injectable()
export class GoianiaManualCaptchaService {
  constructor(private readonly manualCaptchaWait: GoianiaManualCaptchaWaitService) {}

  waitForResolution(
    context: ProviderExecutionContext,
    page: Page,
    metadata?: Record<string, unknown>
  ) {
    return this.manualCaptchaWait.waitForManualCaptcha(context, page, metadata);
  }

  markWaitingStatus(
    context: ProviderExecutionContext,
    runtime: ProviderRuntimeBridge,
    metadata?: Record<string, unknown>
  ) {
    return this.manualCaptchaWait.markWaitingStatus(context, runtime, metadata);
  }
}
