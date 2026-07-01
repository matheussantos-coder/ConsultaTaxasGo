import { Injectable, Logger, NotFoundException } from "@nestjs/common";
import { DailyBatchSummaryEmailStatus, Prisma } from "@prisma/client";
import {
  deliverDailyBatchSummary,
  parseSummaryEmailRecipients,
  readSummaryBoolean,
  renderDailyBatchSummary,
  resolveDailyBatchSummaryRecipients
} from "@fiscal/shared";
import { PrismaService } from "../prisma.service";

@Injectable()
export class DailyBatchSummaryEmailService {
  private readonly logger = new Logger(DailyBatchSummaryEmailService.name);

  constructor(private readonly prisma: PrismaService) {}

  isAutomaticEnabled() {
    return readSummaryBoolean(process.env, "DAILY_BATCH_SUMMARY_EMAIL_ENABLED", false);
  }

  async send(batchId: string, options: { automatic: boolean; requestedBy?: string; homologation?: boolean }) {
    if (options.automatic) {
      const existing = await this.prisma.dailyBatchSummaryEmail.findUnique({ where: { deduplicationKey: `auto:${batchId}` } });
      if (existing) return existing;
    }

    const run = await this.loadRun(batchId);
    const homologation = options.homologation ?? readSummaryBoolean(process.env, "EMAIL_TEST_MODE", true);
    const render = renderDailyBatchSummary(this.mapRun(run, homologation), {
      includeSuccess: readSummaryBoolean(process.env, "DAILY_BATCH_SUMMARY_EMAIL_INCLUDE_SUCCESS", true),
      includeErrors: readSummaryBoolean(process.env, "DAILY_BATCH_SUMMARY_EMAIL_INCLUDE_ERRORS", true),
      includeSkipped: readSummaryBoolean(process.env, "DAILY_BATCH_SUMMARY_EMAIL_INCLUDE_SKIPPED", true)
    });
    const configuredTo = parseSummaryEmailRecipients(process.env.DAILY_BATCH_SUMMARY_EMAIL_TO);
    const configuredCc = parseSummaryEmailRecipients(process.env.DAILY_BATCH_SUMMARY_EMAIL_CC);
    const attempt = await this.prisma.dailyBatchSummaryEmail.create({
      data: {
        batchId,
        tenantId: run.tenantId,
        workspaceId: run.workspaceId,
        status: DailyBatchSummaryEmailStatus.GENERATING,
        subject: render.subject,
        toEmails: configuredTo,
        ccEmails: configuredCc,
        requestedBy: options.requestedBy,
        automatic: options.automatic,
        deduplicationKey: options.automatic ? `auto:${batchId}` : null,
        metadata: { ...render.metadata, homologation }
      }
    });

    try {
      const recipients = resolveDailyBatchSummaryRecipients(process.env);
      const delivery = await deliverDailyBatchSummary({
        subject: render.subject,
        bodyText: render.bodyText,
        bodyHtml: render.bodyHtml,
        to: recipients.to,
        cc: recipients.cc,
        env: process.env
      });
      const updated = await this.prisma.dailyBatchSummaryEmail.update({
        where: { id: attempt.id },
        data: {
          status: delivery.status === "SENT" ? DailyBatchSummaryEmailStatus.SENT : DailyBatchSummaryEmailStatus.DRY_RUN,
          toEmails: recipients.to,
          ccEmails: recipients.cc,
          sentAt: delivery.sentAt,
          providerName: delivery.providerName,
          providerMessageId: delivery.providerMessageId,
          providerHttpStatus: delivery.providerHttpStatus,
          errorCode: null,
          errorMessage: null
        }
      });
      this.logger.log({ message: "Daily batch summary email processed", batchId, status: updated.status, recipients: recipients.to, cc: recipients.cc });
      return updated;
    } catch (error) {
      const safeError = this.safeError(error);
      const failed = await this.prisma.dailyBatchSummaryEmail.update({
        where: { id: attempt.id },
        data: {
          status: DailyBatchSummaryEmailStatus.FAILED,
          errorCode: safeError.code,
          errorMessage: safeError.message
        }
      });
      this.logger.error({ message: "Daily batch summary email failed", batchId, attemptId: failed.id, recipients: configuredTo, errorCode: safeError.code });
      throw error;
    }
  }

  private async loadRun(batchId: string) {
    const run = await this.prisma.dailyBatchRun.findUnique({
      where: { id: batchId },
      include: {
        items: {
          orderBy: [{ provider: "asc" }, { createdAt: "asc" }],
          include: {
            client: { select: { name: true } },
            clientProviderAccount: { select: { municipalRegistration: true } },
            consultation: {
              select: {
                normalizedDebts: { select: { id: true } },
                evidences: { where: { evidenceType: "PDF_CAPTURED" }, select: { id: true }, take: 1 }
              }
            }
          }
        }
      }
    });
    if (!run) throw new NotFoundException("Lote diario nao encontrado");
    return run;
  }

  private mapRun(run: Awaited<ReturnType<DailyBatchSummaryEmailService["loadRun"]>>, homologation?: boolean) {
    return {
      ...run,
      batchId: run.id,
      homologation,
      items: run.items.map((item) => ({
        clientName: item.client.name,
        provider: item.provider,
        city: item.city,
        municipalRegistrationMasked: this.maskIdentifier(item.clientProviderAccount?.municipalRegistration ?? ""),
        status: item.status,
        consultationId: item.consultationId,
        errorCode: item.errorCode,
        errorMessage: item.errorMessage,
        manualReviewRequired: item.manualReviewRequired,
        debtsCount: item.consultation?.normalizedDebts.length ?? 0,
        pdfEmitted: Boolean(item.consultation?.evidences.length)
      }))
    };
  }

  private maskIdentifier(value: string) {
    const digits = value.replace(/\D/g, "");
    if (digits.length <= 4) return "****";
    return `${digits.slice(0, 2)}***${digits.slice(-2)}`;
  }

  private safeError(error: unknown) {
    const raw = error instanceof Error ? error.message : String(error);
    return { code: raw.replace(/[^A-Z0-9_]/giu, "_").slice(0, 100) || "SUMMARY_EMAIL_FAILED", message: raw.replace(/[\r\n]/g, " ").replace(/\d{5,}/g, "[masked]").slice(0, 500) };
  }
}
