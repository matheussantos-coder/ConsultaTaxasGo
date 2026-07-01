import { Injectable, Logger, NotFoundException } from "@nestjs/common";
import { DailyBatchSummaryEmailStatus } from "@prisma/client";
import {
  deliverDailyBatchSummary,
  parseSummaryEmailRecipients,
  readSummaryBoolean,
  renderDailyBatchSummary,
  resolveDailyBatchSummaryRecipients
} from "@fiscal/shared";
import { PrismaService } from "../prisma/prisma.service";

@Injectable()
export class DailyBatchSummaryEmailOperationsService {
  private readonly logger = new Logger(DailyBatchSummaryEmailOperationsService.name);

  constructor(private readonly prisma: PrismaService) {}

  async send(input: { batchId: string; tenantId: string; workspaceId: string; requestedBy?: string; homologation?: boolean }) {
    const run = await this.prisma.dailyBatchRun.findFirst({
      where: { id: input.batchId, tenantId: input.tenantId, workspaceId: input.workspaceId },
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

    const homologation = input.homologation ?? readSummaryBoolean(process.env, "EMAIL_TEST_MODE", true);
    const render = renderDailyBatchSummary({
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
    }, {
      includeSuccess: readSummaryBoolean(process.env, "DAILY_BATCH_SUMMARY_EMAIL_INCLUDE_SUCCESS", true),
      includeErrors: readSummaryBoolean(process.env, "DAILY_BATCH_SUMMARY_EMAIL_INCLUDE_ERRORS", true),
      includeSkipped: readSummaryBoolean(process.env, "DAILY_BATCH_SUMMARY_EMAIL_INCLUDE_SKIPPED", true)
    });
    const configuredTo = parseSummaryEmailRecipients(process.env.DAILY_BATCH_SUMMARY_EMAIL_TO);
    const configuredCc = parseSummaryEmailRecipients(process.env.DAILY_BATCH_SUMMARY_EMAIL_CC);
    const attempt = await this.prisma.dailyBatchSummaryEmail.create({
      data: {
        batchId: run.id,
        tenantId: run.tenantId,
        workspaceId: run.workspaceId,
        status: DailyBatchSummaryEmailStatus.GENERATING,
        subject: render.subject,
        toEmails: configuredTo,
        ccEmails: configuredCc,
        requestedBy: input.requestedBy,
        automatic: false,
        metadata: { ...render.metadata, homologation }
      }
    });

    try {
      const recipients = resolveDailyBatchSummaryRecipients(process.env);
      const delivery = await deliverDailyBatchSummary({ subject: render.subject, bodyText: render.bodyText, bodyHtml: render.bodyHtml, to: recipients.to, cc: recipients.cc, env: process.env });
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
      this.logger.log({ message: "Daily batch summary email processed manually", batchId: run.id, status: updated.status, recipients: recipients.to, cc: recipients.cc });
      return this.mapAttempt(updated);
    } catch (error) {
      const safe = this.safeError(error);
      const failed = await this.prisma.dailyBatchSummaryEmail.update({
        where: { id: attempt.id },
        data: { status: DailyBatchSummaryEmailStatus.FAILED, errorCode: safe.code, errorMessage: safe.message }
      });
      this.logger.error({ message: "Manual daily batch summary email failed", batchId: run.id, attemptId: failed.id, recipients: configuredTo, errorCode: safe.code });
      return this.mapAttempt(failed);
    }
  }

  private mapAttempt(attempt: { id: string; status: DailyBatchSummaryEmailStatus; subject: string; toEmails: unknown; ccEmails: unknown; generatedAt: Date; sentAt: Date | null; providerMessageId: string | null; errorCode: string | null; errorMessage: string | null; automatic: boolean }) {
    return {
      success: attempt.status === DailyBatchSummaryEmailStatus.SENT || attempt.status === DailyBatchSummaryEmailStatus.DRY_RUN,
      id: attempt.id,
      status: attempt.status,
      subject: attempt.subject,
      to: attempt.toEmails,
      cc: attempt.ccEmails,
      generatedAt: attempt.generatedAt.toISOString(),
      sentAt: attempt.sentAt?.toISOString() ?? null,
      providerMessageId: attempt.providerMessageId,
      errorCode: attempt.errorCode,
      errorMessage: attempt.errorMessage,
      automatic: attempt.automatic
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
