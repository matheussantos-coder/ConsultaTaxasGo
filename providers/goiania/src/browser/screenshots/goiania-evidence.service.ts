import path from "path";
import { Inject, Injectable } from "@nestjs/common";
import {
  CONSULTATION_EVIDENCE_TYPES,
  EXECUTION_EVENT_TYPES,
  PROVIDER_RUNTIME_TOKEN,
  ProviderExecutionContext,
  ProviderRuntimeBridge,
  ProviderRuntimeEvidenceInput
} from "@fiscal/shared";
import { Page } from "playwright";

type EvidenceInput = ProviderRuntimeEvidenceInput;

@Injectable()
export class GoianiaEvidenceService {
  constructor(
    @Inject(PROVIDER_RUNTIME_TOKEN)
    private readonly runtime: ProviderRuntimeBridge
  ) {}

  async captureScreenshot(
    context: ProviderExecutionContext,
    page: Page,
    evidenceType: EvidenceInput["evidenceType"],
    label: string
  ) {
    if (page.isClosed()) {
      await this.emitSkippedEvidenceEvent(context, evidenceType, label, "page-closed");
      return null;
    }

    const fileName = this.buildFileName(context.consultationId, label, "png");
    const content = await page.screenshot({
      fullPage: true,
      type: "png"
    });

    return this.persistArtifact(context, {
      evidenceType,
      fileName,
      content,
      mimeType: "image/png",
      metadata: {
        label,
        pageUrl: page.url()
      }
    });
  }

  async captureHtml(
    context: ProviderExecutionContext,
    page: Page,
    evidenceType: EvidenceInput["evidenceType"],
    label: string
  ) {
    if (page.isClosed()) {
      await this.emitSkippedEvidenceEvent(context, evidenceType, label, "page-closed");
      return null;
    }

    const fileName = this.buildFileName(context.consultationId, label, "html");
    const content = await page.content();

    return this.persistArtifact(context, {
      evidenceType,
      fileName,
      content,
      mimeType: "text/html; charset=utf-8",
      metadata: {
        label,
        pageUrl: page.url(),
        title: await page.title().catch(() => null)
      }
    });
  }

  async captureReconSnapshot(
    context: ProviderExecutionContext,
    page: Page,
    stage: string
  ) {
    const screenshot = await this.captureScreenshot(
      context,
      page,
      CONSULTATION_EVIDENCE_TYPES.SCREENSHOT_RECON,
      `${stage}-recon`
    );
    const html = await this.captureHtml(
      context,
      page,
      CONSULTATION_EVIDENCE_TYPES.HTML_RECON,
      `${stage}-recon`
    );

    await this.runtime.emitEvent(context, {
      type: EXECUTION_EVENT_TYPES.SAFE_CHECKPOINT_REACHED,
      level: "INFO",
      message: "Reverse-engineering snapshot captured",
      metadata: {
        stage,
        screenshotEvidenceId: screenshot?.id ?? null,
        htmlEvidenceId: html?.id ?? null,
        pageUrl: page.isClosed() ? null : page.url()
      }
    });

    return {
      screenshot,
      html
    };
  }

  async persistArtifact(context: ProviderExecutionContext, input: EvidenceInput) {
    return this.runtime.persistEvidence(context, input);
  }

  private buildFileName(consultationId: string, label: string, extension: string) {
    const safeLabel = this.sanitizeSegment(label);
    return `${consultationId}-${safeLabel}.${extension}`;
  }

  private sanitizeSegment(value: string) {
    const baseName = path.basename(value).trim().toLowerCase();
    const normalized = baseName.replace(/[^a-z0-9-_]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
    return normalized || "artifact";
  }

  private async emitSkippedEvidenceEvent(
    context: ProviderExecutionContext,
    evidenceType: EvidenceInput["evidenceType"],
    label: string,
    reason: string
  ) {
    await this.runtime.emitEvent(context, {
      type: EXECUTION_EVENT_TYPES.PORTAL_UNAVAILABLE,
      level: "WARN",
      message: "Evidence capture skipped",
      metadata: {
        evidenceType,
        label,
        reason
      }
    });
  }
}
