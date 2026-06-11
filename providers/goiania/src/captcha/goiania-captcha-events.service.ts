import { Inject, Injectable } from "@nestjs/common";
import {
  EXECUTION_EVENT_TYPES,
  PROVIDER_RUNTIME_TOKEN,
  ProviderExecutionContext,
  ProviderRuntimeBridge
} from "@fiscal/shared";

@Injectable()
export class GoianiaCaptchaEventsService {
  constructor(
    @Inject(PROVIDER_RUNTIME_TOKEN)
    private readonly runtime: ProviderRuntimeBridge
  ) {}

  async solverStarted(context: ProviderExecutionContext, metadata?: Record<string, unknown>) {
    await this.runtime.emitEvent(context, {
      type: EXECUTION_EVENT_TYPES.CAPTCHA_SOLVER_STARTED,
      level: "INFO",
      message: "Captcha solver flow started",
      metadata
    });
    await this.runtime.recordMetric("captcha_solver_total");
  }

  async providerSelected(context: ProviderExecutionContext, metadata?: Record<string, unknown>) {
    await this.runtime.emitEvent(context, {
      type: EXECUTION_EVENT_TYPES.CAPTCHA_PROVIDER_SELECTED,
      level: "INFO",
      message: "Captcha provider selected",
      metadata
    });
  }

  async providerFailed(context: ProviderExecutionContext, metadata?: Record<string, unknown>) {
    await this.runtime.emitEvent(context, {
      type: EXECUTION_EVENT_TYPES.CAPTCHA_PROVIDER_FAILED,
      level: "WARN",
      message: "Captcha provider failed",
      metadata
    });
  }

  async providerFallback(context: ProviderExecutionContext, metadata?: Record<string, unknown>) {
    await this.runtime.emitEvent(context, {
      type: EXECUTION_EVENT_TYPES.CAPTCHA_PROVIDER_FALLBACK,
      level: "WARN",
      message: "Captcha provider fallback activated",
      metadata
    });
  }

  async providerSwitched(context: ProviderExecutionContext, metadata?: Record<string, unknown>) {
    await this.runtime.emitEvent(context, {
      type: EXECUTION_EVENT_TYPES.CAPTCHA_PROVIDER_SWITCHED,
      level: "INFO",
      message: "Captcha provider switched",
      metadata
    });
  }

  async twoCaptchaProviderReady(context: ProviderExecutionContext, metadata?: Record<string, unknown>) {
    await this.runtime.emitEvent(context, {
      type: EXECUTION_EVENT_TYPES.TWOCAPTCHA_PROVIDER_READY,
      level: "INFO",
      message: "2Captcha provider ready",
      metadata
    });
  }

  async twoCaptchaApiKeyMissing(context: ProviderExecutionContext, metadata?: Record<string, unknown>) {
    await this.runtime.emitEvent(context, {
      type: EXECUTION_EVENT_TYPES.TWOCAPTCHA_API_KEY_MISSING,
      level: "ERROR",
      message: "TWOCAPTCHA_API_KEY missing",
      metadata
    });
  }

  async sitekeyDetected(context: ProviderExecutionContext, metadata?: Record<string, unknown>) {
    await this.runtime.emitEvent(context, {
      type: EXECUTION_EVENT_TYPES.CAPTCHA_SITEKEY_DETECTED,
      level: "INFO",
      message: "Captcha sitekey detected",
      metadata
    });
  }

  async tokenRequested(context: ProviderExecutionContext, metadata?: Record<string, unknown>) {
    await this.runtime.emitEvent(context, {
      type: EXECUTION_EVENT_TYPES.CAPTCHA_TOKEN_REQUESTED,
      level: "INFO",
      message: "Captcha token requested from external solver",
      metadata
    });
  }

  async tokenReceived(context: ProviderExecutionContext, metadata?: Record<string, unknown>) {
    await this.runtime.emitEvent(context, {
      type: EXECUTION_EVENT_TYPES.CAPTCHA_TOKEN_RECEIVED,
      level: "INFO",
      message: "Captcha token received from external solver",
      metadata
    });
  }

  async tokenInjected(context: ProviderExecutionContext, metadata?: Record<string, unknown>) {
    await this.runtime.emitEvent(context, {
      type: EXECUTION_EVENT_TYPES.CAPTCHA_TOKEN_INJECTED,
      level: "INFO",
      message: "Captcha token injected into consultation flow",
      metadata
    });
    await this.runtime.recordMetric("captcha_token_injection_total");
  }

  async solverFailed(context: ProviderExecutionContext, metadata?: Record<string, unknown>) {
    await this.runtime.emitEvent(context, {
      type: EXECUTION_EVENT_TYPES.CAPTCHA_SOLVER_FAILED,
      level: "ERROR",
      message: "Captcha solver failed",
      metadata
    });
    await this.runtime.recordMetric("captcha_solver_failure_total");
  }

  async solverTimeout(context: ProviderExecutionContext, metadata?: Record<string, unknown>) {
    await this.runtime.emitEvent(context, {
      type: EXECUTION_EVENT_TYPES.CAPTCHA_SOLVER_TIMEOUT,
      level: "ERROR",
      message: "Captcha solver timeout reached",
      metadata
    });
    await this.runtime.recordMetric("captcha_solver_timeout_total");
  }

  async validationSucceeded(context: ProviderExecutionContext, metadata?: Record<string, unknown>) {
    await this.runtime.emitEvent(context, {
      type: EXECUTION_EVENT_TYPES.CAPTCHA_VALIDATION_SUCCESS,
      level: "INFO",
      message: "Captcha token validated by active provider",
      metadata
    });
    await this.runtime.emitEvent(context, {
      type: EXECUTION_EVENT_TYPES.CAPTCHA_VALIDATION_SUCCEEDED,
      level: "INFO",
      message: "Captcha token accepted by portal",
      metadata
    });
    await this.runtime.recordMetric("captcha_validation_success_total");
  }

  async providerValidationSuccess(context: ProviderExecutionContext, metadata?: Record<string, unknown>) {
    await this.runtime.emitEvent(context, {
      type: EXECUTION_EVENT_TYPES.CAPTCHA_VALIDATION_SUCCESS,
      level: "INFO",
      message: "Captcha provider returned a valid token",
      metadata
    });
  }

  async validationFailed(context: ProviderExecutionContext, metadata?: Record<string, unknown>) {
    await this.runtime.emitEvent(context, {
      type: EXECUTION_EVENT_TYPES.CAPTCHA_VALIDATION_FAILURE,
      level: "WARN",
      message: "Captcha validation failure detected",
      metadata
    });
    await this.runtime.emitEvent(context, {
      type: EXECUTION_EVENT_TYPES.CAPTCHA_VALIDATION_FAILED,
      level: "WARN",
      message: "Captcha token rejected by portal",
      metadata
    });
    await this.runtime.recordMetric("captcha_validation_failure_total");
  }

  async emissionSurfaceDiscovered(context: ProviderExecutionContext, metadata?: Record<string, unknown>) {
    await this.runtime.emitEvent(context, {
      type: EXECUTION_EVENT_TYPES.EMISSION_SURFACE_DISCOVERED,
      level: "INFO",
      message: "Emission surface discovered",
      metadata
    });
  }

  async emissionRequestCaptured(context: ProviderExecutionContext, metadata?: Record<string, unknown>) {
    await this.runtime.emitEvent(context, {
      type: EXECUTION_EVENT_TYPES.EMISSION_REQUEST_CAPTURED,
      level: "INFO",
      message: "Emission request captured",
      metadata
    });
  }

  async manualCaptchaRequired(context: ProviderExecutionContext, metadata?: Record<string, unknown>) {
    await this.runtime.emitEvent(context, {
      type: EXECUTION_EVENT_TYPES.MANUAL_CAPTCHA_REQUIRED,
      level: "WARN",
      message: "Manual assisted captcha required",
      metadata
    });
    await this.runtime.recordMetric("manual_captcha_total");
  }

  async manualCaptchaWaitStarted(context: ProviderExecutionContext, metadata?: Record<string, unknown>) {
    await this.runtime.emitEvent(context, {
      type: EXECUTION_EVENT_TYPES.MANUAL_CAPTCHA_WAIT_STARTED,
      level: "INFO",
      message: "Manual captcha wait started",
      metadata
    });
    await this.runtime.recordMetric("manual_browser_sessions_total");
  }

  async manualCaptchaDetected(context: ProviderExecutionContext, metadata?: Record<string, unknown>) {
    await this.runtime.emitEvent(context, {
      type: EXECUTION_EVENT_TYPES.MANUAL_CAPTCHA_DETECTED,
      level: "INFO",
      message: "Manual captcha token detected",
      metadata
    });
    if (typeof metadata?.waitMs === "number") {
      await this.runtime.recordMetric(`manual_captcha_wait_ms:${metadata.waitMs}`);
    }
  }

  async manualCaptchaTimeout(context: ProviderExecutionContext, metadata?: Record<string, unknown>) {
    await this.runtime.emitEvent(context, {
      type: EXECUTION_EVENT_TYPES.MANUAL_CAPTCHA_TIMEOUT,
      level: "ERROR",
      message: "Manual captcha wait timed out",
      metadata
    });
    await this.runtime.recordMetric("manual_captcha_timeout_total");
  }

  async manualCaptchaCompleted(context: ProviderExecutionContext, metadata?: Record<string, unknown>) {
    await this.runtime.emitEvent(context, {
      type: EXECUTION_EVENT_TYPES.MANUAL_CAPTCHA_COMPLETED,
      level: "INFO",
      message: "Manual captcha completed",
      metadata
    });
    await this.runtime.recordMetric("manual_captcha_success_total");
  }

  async pdfEndpointDiscovered(context: ProviderExecutionContext, metadata?: Record<string, unknown>) {
    await this.runtime.emitEvent(context, {
      type: EXECUTION_EVENT_TYPES.PDF_ENDPOINT_DISCOVERED,
      level: "WARN",
      message: "PDF endpoint discovered",
      metadata
    });
  }

  async pdfDownloadStarted(context: ProviderExecutionContext, metadata?: Record<string, unknown>) {
    await this.runtime.emitEvent(context, {
      type: EXECUTION_EVENT_TYPES.PDF_DOWNLOAD_STARTED,
      level: "WARN",
      message: "PDF download started",
      metadata
    });
  }

  async pdfCaptured(context: ProviderExecutionContext, metadata?: Record<string, unknown>) {
    await this.runtime.emitEvent(context, {
      type: EXECUTION_EVENT_TYPES.PDF_CAPTURED,
      level: "INFO",
      message: "PDF captured",
      metadata
    });
    await this.runtime.recordMetric("real_pdf_capture_total");
  }

  async pdfDownloadCompleted(context: ProviderExecutionContext, metadata?: Record<string, unknown>) {
    await this.runtime.emitEvent(context, {
      type: EXECUTION_EVENT_TYPES.PDF_DOWNLOAD_COMPLETED,
      level: "INFO",
      message: "PDF download completed",
      metadata
    });
  }

  async nopechaExtensionStarted(context: ProviderExecutionContext, metadata?: Record<string, unknown>) {
    await this.runtime.emitEvent(context, {
      type: EXECUTION_EVENT_TYPES.NOPECHA_EXTENSION_STARTED,
      level: "INFO",
      message: "NopeCHA browser extension started",
      metadata
    });
    await this.runtime.recordMetric("nopecha_extension_total");
  }

  async nopechaExtensionReady(context: ProviderExecutionContext, metadata?: Record<string, unknown>) {
    await this.runtime.emitEvent(context, {
      type: EXECUTION_EVENT_TYPES.NOPECHA_EXTENSION_READY,
      level: "INFO",
      message: "NopeCHA browser extension ready",
      metadata
    });
  }

  async nopechaExtensionNotFound(context: ProviderExecutionContext, metadata?: Record<string, unknown>) {
    await this.runtime.emitEvent(context, {
      type: EXECUTION_EVENT_TYPES.NOPECHA_EXTENSION_NOT_FOUND,
      level: "ERROR",
      message: "NopeCHA browser extension path not found",
      metadata
    });
    await this.runtime.recordMetric("nopecha_extension_failure_total");
  }

  async nopechaExtensionTokenDetected(context: ProviderExecutionContext, metadata?: Record<string, unknown>) {
    await this.runtime.emitEvent(context, {
      type: EXECUTION_EVENT_TYPES.NOPECHA_EXTENSION_TOKEN_DETECTED,
      level: "INFO",
      message: "NopeCHA browser extension detected captcha token",
      metadata
    });
    if (typeof metadata?.latencyMs === "number") {
      await this.runtime.recordMetric(`nopecha_extension_latency_ms:${metadata.latencyMs}`);
    }
    await this.runtime.recordMetric("nopecha_extension_success_total");
  }

  async nopechaExtensionTimeout(context: ProviderExecutionContext, metadata?: Record<string, unknown>) {
    await this.runtime.emitEvent(context, {
      type: EXECUTION_EVENT_TYPES.NOPECHA_EXTENSION_TIMEOUT,
      level: "ERROR",
      message: "NopeCHA browser extension timed out",
      metadata
    });
    await this.runtime.recordMetric("nopecha_extension_timeout_total");
  }

  async nopechaExtensionFailed(context: ProviderExecutionContext, metadata?: Record<string, unknown>) {
    await this.runtime.emitEvent(context, {
      type: EXECUTION_EVENT_TYPES.NOPECHA_EXTENSION_FAILED,
      level: "ERROR",
      message: "NopeCHA browser extension failed",
      metadata
    });
    await this.runtime.recordMetric("nopecha_extension_failure_total");
  }
}
