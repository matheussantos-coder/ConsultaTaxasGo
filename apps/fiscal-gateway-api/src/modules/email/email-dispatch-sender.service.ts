import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  NotFoundException
} from "@nestjs/common";
import {
  EMAIL_ATTACHMENT_STATUSES,
  EMAIL_DELIVERY_MODES,
  EMAIL_DISPATCH_STATUSES,
  type EmailEventTypeValue,
  EmailSendDispatchResult
} from "@fiscal/shared";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { EmailEventService } from "./email-event.service";
import { LocawebSmtpClient, LocawebSmtpClientError } from "./locaweb-smtp.client";

@Injectable()
export class EmailDispatchSenderService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly emailEventService: EmailEventService,
    private readonly locawebSmtpClient: LocawebSmtpClient
  ) {}

  async send(input: {
    dispatchId: string;
    tenantId: string;
    workspaceId: string;
  }): Promise<EmailSendDispatchResult> {
    const dispatch = await this.prisma.emailDispatch.findFirst({
      where: {
        id: input.dispatchId,
        tenantId: input.tenantId,
        workspaceId: input.workspaceId
      },
      include: {
        attachments: true
      }
    });

    if (!dispatch) {
      throw new NotFoundException("Email dispatch nao encontrado");
    }

    const allowedStatuses = new Set<string>([
      EMAIL_DISPATCH_STATUSES.READY,
      EMAIL_DISPATCH_STATUSES.DRY_RUN,
      EMAIL_DISPATCH_STATUSES.PENDING
    ]);

    if (!allowedStatuses.has(dispatch.status)) {
      throw new BadRequestException("Status do dispatch nao permite envio");
    }

    const deliveryMode = this.resolveDeliveryMode();
    const testModeApplied = this.isTestModeEnabled();
    const effectiveRecipients = testModeApplied
      ? [this.getRequiredTestRecipient()]
      : this.asStringArray(dispatch.toEmails);
    const effectiveFromEmail = this.resolveFromAddress(dispatch.fromEmail);
    const source = process.env.SERVICE_NAME_API ?? "fiscal-gateway-api";

    await this.markAttachmentsForProviderLimitation(dispatch.id, dispatch.attachments);

    await this.emailEventService.createMany(dispatch.id, source, [
      {
        eventType: "PROVIDER_REQUESTED",
        payload: {
          deliveryMode,
          testModeApplied,
          fromEmail: this.maskEmail(effectiveFromEmail),
          effectiveRecipients,
          attachmentSupport: process.env.LOCAWEB_SMTP_ATTACHMENT_SUPPORT ?? "false"
        }
      }
    ]);

    if (deliveryMode === EMAIL_DELIVERY_MODES.DRY_RUN) {
      const updated = await this.prisma.emailDispatch.update({
        where: { id: dispatch.id },
        data: {
          status: EMAIL_DISPATCH_STATUSES.DRY_RUN,
          lastErrorCode: null,
          lastErrorMessage: null,
          metadata: {
            ...(dispatch.metadata as Record<string, unknown> | null ?? {}),
            effectiveRecipients,
            dryRunSendAt: new Date().toISOString()
          } as Prisma.InputJsonValue
        }
      });

      const events = await this.emailEventService.createMany(dispatch.id, source, [
        {
          eventType: "DRY_RUN_CREATED",
          payload: {
            providerCalled: false,
            effectiveRecipients
          }
        }
      ]);

      return {
        dispatch: this.mapDispatch(updated),
        events: events.map((event) => this.mapEvent(event)),
        deliveryMode,
        providerCalled: false,
        testModeApplied,
        effectiveRecipients
      };
    }

    if (process.env.EMAIL_REAL_SEND_ENABLED !== "true") {
      throw new BadRequestException("BLOCKED_REAL_SEND_NOT_ENABLED");
    }

    if (!process.env.LOCAWEB_SMTP_TOKEN?.trim()) {
      throw new BadRequestException("BLOCKED_MISSING_LOCAWEB_TOKEN");
    }

    try {
      const response = await this.locawebSmtpClient.sendMessage({
        from: effectiveFromEmail,
        to: effectiveRecipients,
        subject: dispatch.subject,
        body: this.decorateBodyForAttachmentSupport(dispatch.bodyText, dispatch.attachments.length > 0),
        cc: [],
        bcc: [],
        headers: {
          ...(dispatch.headers as Record<string, string> | null ?? {}),
          "x-email-mode": "real-gated"
        }
      });

      const updated = await this.prisma.emailDispatch.update({
        where: { id: dispatch.id },
        data: {
          status: response.accepted ? EMAIL_DISPATCH_STATUSES.ACCEPTED : EMAIL_DISPATCH_STATUSES.FAILED,
          providerName: "locaweb",
          fromEmail: effectiveFromEmail,
          providerHttpStatus: response.httpStatus,
          providerLocation: response.locationHeader ?? null,
          providerMessageId: response.providerMessageId ?? null,
          acceptedAt: response.accepted ? new Date() : null,
          dispatchedAt: new Date(),
          lastErrorCode: null,
          lastErrorMessage: null,
          metadata: {
            ...(dispatch.metadata as Record<string, unknown> | null ?? {}),
            effectiveRecipients,
            realSendAt: new Date().toISOString()
          } as Prisma.InputJsonValue
        }
      });

      const events = await this.emailEventService.createMany(dispatch.id, source, [
        {
          eventType: "PROVIDER_ACCEPTED",
          providerMessageId: response.providerMessageId ?? null,
          payload: {
            httpStatus: response.httpStatus,
            locationHeader: response.locationHeader ?? null,
            effectiveRecipients
          }
        }
      ]);

      return {
        dispatch: this.mapDispatch(updated),
        events: events.map((event) => this.mapEvent(event)),
        deliveryMode,
        providerCalled: true,
        testModeApplied,
        effectiveRecipients
      };
    } catch (error) {
      const clientError = error instanceof LocawebSmtpClientError ? error : null;
      const updated = await this.prisma.emailDispatch.update({
        where: { id: dispatch.id },
        data: {
          status: EMAIL_DISPATCH_STATUSES.FAILED,
          providerName: "locaweb",
          fromEmail: effectiveFromEmail,
          failedAt: new Date(),
          dispatchedAt: new Date(),
          providerHttpStatus: clientError?.httpStatus ?? null,
          lastErrorCode: clientError?.code ?? "EMAIL_SEND_FAILED",
          lastErrorMessage: error instanceof Error ? error.message : "EMAIL_SEND_FAILED"
        }
      });

      const events = await this.emailEventService.createMany(dispatch.id, source, [
        {
          eventType: "FAILED",
          payload: {
            errorCode: clientError?.code ?? "EMAIL_SEND_FAILED",
            httpStatus: clientError?.httpStatus ?? null
          }
        }
      ]);

      return {
        dispatch: this.mapDispatch(updated),
        events: events.map((event) => this.mapEvent(event)),
        deliveryMode,
        providerCalled: true,
        testModeApplied,
        effectiveRecipients
      };
    }
  }

  private async markAttachmentsForProviderLimitation(dispatchId: string, attachments: Array<{ id: string; attachStatus: string }>) {
    if (process.env.LOCAWEB_SMTP_ATTACHMENT_SUPPORT === "true" || !attachments.length) {
      return;
    }

    await this.prisma.emailAttachment.updateMany({
      where: {
        emailDispatchId: dispatchId
      },
      data: {
        attachStatus: EMAIL_ATTACHMENT_STATUSES.SKIPPED_BY_PROVIDER_LIMITATION
      }
    });
  }

  private decorateBodyForAttachmentSupport(bodyText: string, hasAttachments: boolean) {
    if (!hasAttachments || process.env.LOCAWEB_SMTP_ATTACHMENT_SUPPORT === "true") {
      return bodyText;
    }

    return `${bodyText}\n\nOs documentos estao disponiveis no sistema.`;
  }

  private resolveFromAddress(currentFromEmail: string) {
    const configured = process.env.EMAIL_FROM_ADDRESS?.trim();
    return configured || currentFromEmail || "dry-run@fiscal.local";
  }

  private maskEmail(value: string) {
    return value.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/giu, (email) => {
      const [localPart, domain] = email.split("@");
      if (!domain) {
        return "***";
      }

      const visible = localPart.slice(0, 2);
      return `${visible}${"*".repeat(Math.max(localPart.length - 2, 1))}@${domain}`;
    });
  }

  private resolveDeliveryMode() {
    if (!this.isClientEmailSendingEnabled() || this.isClientEmailDryRunEnabled()) {
      return EMAIL_DELIVERY_MODES.DRY_RUN;
    }

    const mode = (process.env.EMAIL_DELIVERY_MODE ?? EMAIL_DELIVERY_MODES.DRY_RUN).trim().toLowerCase();
    if (mode === EMAIL_DELIVERY_MODES.REAL) {
      if (!this.isClientEmailRealRecipientsAllowed()) {
        throw new BadRequestException("BLOCKED_CLIENT_REAL_RECIPIENTS_NOT_ALLOWED");
      }

      return EMAIL_DELIVERY_MODES.REAL;
    }

    return EMAIL_DELIVERY_MODES.DRY_RUN;
  }

  private isClientEmailSendingEnabled() {
    return (process.env.CLIENT_EMAIL_SENDING_ENABLED ?? "false").toLowerCase() === "true";
  }

  private isClientEmailDryRunEnabled() {
    return (process.env.CLIENT_EMAIL_DRY_RUN ?? "true").toLowerCase() === "true";
  }

  private isClientEmailRealRecipientsAllowed() {
    return (process.env.CLIENT_EMAIL_ALLOW_REAL_RECIPIENTS ?? "false").toLowerCase() === "true";
  }

  private isTestModeEnabled() {
    return (process.env.EMAIL_TEST_MODE ?? "true").toLowerCase() === "true";
  }

  private getRequiredTestRecipient() {
    const recipient = process.env.EMAIL_TEST_RECIPIENT?.trim();
    if (!recipient) {
      throw new InternalServerErrorException("EMAIL_TEST_RECIPIENT_NOT_CONFIGURED");
    }
    return recipient;
  }

  private asStringArray(value: unknown) {
    return Array.isArray(value) ? value.map((entry) => String(entry)) : [];
  }

  private mapDispatch(dispatch: {
    id: string;
    tenantId: string;
    workspaceId: string;
    clientId: string;
    consultationId: string | null;
    providerId: string | null;
    clientProviderAccountId: string | null;
    correlationId: string;
    channel: string;
    templateKey: string;
    subject: string;
    bodyText: string;
    bodyHtml: string | null;
    fromEmail: string;
    toEmails: unknown;
    ccEmails: unknown;
    bccEmails: unknown;
    headers: unknown;
    status: string;
    providerName: string;
    providerMessageId: string | null;
    providerLocation: string | null;
    providerHttpStatus: number | null;
    scheduledFor: Date | null;
    requestedAt: Date;
    dispatchedAt: Date | null;
    acceptedAt: Date | null;
    failedAt: Date | null;
    lastStatusCheckAt: Date | null;
    lastErrorCode: string | null;
    lastErrorMessage: string | null;
    metadata: unknown;
    createdAt: Date;
    updatedAt: Date;
  }) {
    return {
      id: dispatch.id,
      tenantId: dispatch.tenantId,
      workspaceId: dispatch.workspaceId,
      clientId: dispatch.clientId,
      consultationId: dispatch.consultationId,
      providerId: dispatch.providerId,
      clientProviderAccountId: dispatch.clientProviderAccountId,
      correlationId: dispatch.correlationId,
      channel: dispatch.channel as "EMAIL",
      templateKey: dispatch.templateKey,
      subject: dispatch.subject,
      bodyText: dispatch.bodyText,
      bodyHtml: dispatch.bodyHtml,
      fromEmail: dispatch.fromEmail,
      toEmails: this.asStringArray(dispatch.toEmails),
      ccEmails: this.asStringArray(dispatch.ccEmails),
      bccEmails: this.asStringArray(dispatch.bccEmails),
      headers: (dispatch.headers as Record<string, string> | null) ?? null,
      status: dispatch.status as keyof typeof EMAIL_DISPATCH_STATUSES,
      providerName: dispatch.providerName,
      providerMessageId: dispatch.providerMessageId,
      providerLocation: dispatch.providerLocation,
      providerHttpStatus: dispatch.providerHttpStatus,
      scheduledFor: dispatch.scheduledFor?.toISOString() ?? null,
      requestedAt: dispatch.requestedAt.toISOString(),
      dispatchedAt: dispatch.dispatchedAt?.toISOString() ?? null,
      acceptedAt: dispatch.acceptedAt?.toISOString() ?? null,
      failedAt: dispatch.failedAt?.toISOString() ?? null,
      lastStatusCheckAt: dispatch.lastStatusCheckAt?.toISOString() ?? null,
      lastErrorCode: dispatch.lastErrorCode,
      lastErrorMessage: dispatch.lastErrorMessage,
      metadata: (dispatch.metadata as Record<string, unknown> | null) ?? null,
      createdAt: dispatch.createdAt.toISOString(),
      updatedAt: dispatch.updatedAt.toISOString()
    };
  }

  private mapEvent(event: {
    id: string;
    emailDispatchId: string;
    providerMessageId: string | null;
    eventType: string;
    eventAt: Date;
    source: string;
    payload: unknown;
    createdAt: Date;
  }) {
    return {
      id: event.id,
      emailDispatchId: event.emailDispatchId,
      providerMessageId: event.providerMessageId,
        eventType: event.eventType as EmailEventTypeValue,
        eventAt: event.eventAt.toISOString(),
        source: event.source,
      payload: (event.payload as Record<string, unknown> | null) ?? null,
      createdAt: event.createdAt.toISOString()
    };
  }
}
