import { Injectable, Logger, OnModuleDestroy } from "@nestjs/common";
import { Job, QueueEvents, Worker } from "bullmq";
import IORedis from "ioredis";
import { EMAIL_DISPATCH_QUEUE, EmailDispatchJobPayload } from "@fiscal/shared";
import { InternalApiService } from "../services/daily-batch/internal-api.service";
import { OperationNotificationService } from "../services/daily-batch/operation-notification.service";

@Injectable()
export class EmailDispatchProcessor implements OnModuleDestroy {
  private readonly logger = new Logger(EmailDispatchProcessor.name);
  private connection?: IORedis;
  private queueEvents?: QueueEvents;
  private worker?: Worker<EmailDispatchJobPayload>;

  constructor(
    private readonly internalApi: InternalApiService,
    private readonly notifications: OperationNotificationService
  ) {}

  start() {
    if (!this.connection) {
      this.connection = new IORedis(process.env.REDIS_URL ?? "redis://localhost:6379", {
        maxRetriesPerRequest: null
      });
      this.queueEvents = new QueueEvents(process.env.EMAIL_DISPATCH_QUEUE_NAME ?? EMAIL_DISPATCH_QUEUE, {
        connection: this.connection
      });
      this.worker = new Worker<EmailDispatchJobPayload>(
        process.env.EMAIL_DISPATCH_QUEUE_NAME ?? EMAIL_DISPATCH_QUEUE,
        (job) => this.process(job),
        {
          connection: this.connection,
          concurrency: 2
        }
      );
    }
    this.logger.log("Email dispatch worker started");
  }

  async process(job: Job<EmailDispatchJobPayload>) {
    try {
      const result = await this.internalApi.post<any>(
        `/api/v1/internal/email-dispatch/consultations/${job.data.consultationId}/send-tax-email`,
        {
          tenantId: job.data.tenantId,
          workspaceId: job.data.workspaceId,
          dryRun: job.data.dryRun,
          trigger: job.data.trigger
        }
      );

      const status = result.sent
        ? "EMAIL_DISPATCH_SENT"
        : result.reason === "CONSULTATION_WITHOUT_DEBTS"
          ? "EMAIL_DISPATCH_SKIPPED_NO_DEBTS"
          : result.reason === "CLIENT_CONTACT_NOT_FOUND"
            ? "EMAIL_DISPATCH_SKIPPED_NO_ACTIVE_CONTACT"
            : result.reason === "BLOCKED_NON_FINAL_GUIDE_PDF"
              ? "EMAIL_DISPATCH_BLOCKED_NON_FINAL_GUIDE_PDF"
            : result.reason === "BLOCKED_MISSING_PDF_ATTACHMENT"
              ? "EMAIL_DISPATCH_BLOCKED_MISSING_PDF_ATTACHMENT"
              : "EMAIL_DISPATCH_SKIPPED";

      if (
        String(status).includes("FAILED")
        || result.reason === "CLIENT_CONTACT_NOT_FOUND"
        || result.reason === "BLOCKED_MISSING_PDF_ATTACHMENT"
        || result.reason === "BLOCKED_NON_FINAL_GUIDE_PDF"
      ) {
        await this.notifications.sendAlert({
          code:
            result.reason === "CLIENT_CONTACT_NOT_FOUND"
              ? "CLIENT_CONTACT_NOT_FOUND"
              : result.reason === "BLOCKED_NON_FINAL_GUIDE_PDF"
                ? "EMAIL_ATTACHMENT_INVALID_CONTENT"
              : result.reason === "BLOCKED_MISSING_PDF_ATTACHMENT"
                ? "EMAIL_ATTACHMENT_MISSING"
                : "EMAIL_PROVIDER_REJECTED",
          environment: process.env.NODE_ENV ?? "development",
          provider: result.consultation?.providerCode ?? null,
          clientMasked: this.maskClient(result.client?.name ?? null),
          consultationId: result.consultation?.id ?? job.data.consultationId,
          batchId: job.data.batchId ?? null,
          error: result.reason ?? status,
          recommendedAction: "Revisar dispatch de e-mail e anexos PDF",
          reportPath: null,
          logPath: null
        });
      }

      return {
        status,
        result
      };
    } catch (error) {
      await this.notifications.sendAlert({
        code: "EMAIL_PROVIDER_REJECTED",
        environment: process.env.NODE_ENV ?? "development",
        consultationId: job.data.consultationId,
        batchId: job.data.batchId ?? null,
        error: error instanceof Error ? error.message : "EMAIL_DISPATCH_FAILED",
        recommendedAction: "Verificar endpoint interno e Locaweb SMTP",
        provider: null,
        clientMasked: null,
        logPath: null,
        reportPath: null
      });
      throw error;
    }
  }

  private maskClient(value: string | null) {
    if (!value) {
      return null;
    }
    return `${value.slice(0, 2)}***`;
  }

  async onModuleDestroy() {
    await this.worker?.close();
    await this.queueEvents?.close();
    await this.connection?.quit();
  }
}
