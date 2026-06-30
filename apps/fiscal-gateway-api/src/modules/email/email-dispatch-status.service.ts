import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import {
  EMAIL_DISPATCH_STATUSES,
  type EmailDispatchStatusPollResult,
  type EmailEventTypeValue
} from "@fiscal/shared";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { EmailEventService } from "./email-event.service";
import { LocawebSmtpClient } from "./locaweb-smtp.client";

@Injectable()
export class EmailDispatchStatusService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly emailEventService: EmailEventService,
    private readonly locawebSmtpClient: LocawebSmtpClient
  ) {}

  async pollStatus(input: {
    dispatchId: string;
    tenantId: string;
    workspaceId: string;
  }): Promise<EmailDispatchStatusPollResult> {
    const dispatch = await this.prisma.emailDispatch.findFirst({
      where: {
        id: input.dispatchId,
        tenantId: input.tenantId,
        workspaceId: input.workspaceId
      }
    });

    if (!dispatch) {
      throw new NotFoundException("Email dispatch nao encontrado");
    }

    if (!dispatch.dispatchedAt) {
      throw new BadRequestException("Dispatch ainda nao foi enviado");
    }

    const source = process.env.SERVICE_NAME_API ?? "fiscal-gateway-api";
    const checkedAt = new Date();
    const providerMessageId = dispatch.providerMessageId?.trim() || null;
    const currentMetadata = this.asRecord(dispatch.metadata);

    if (!providerMessageId) {
      const updated = await this.prisma.emailDispatch.update({
        where: { id: dispatch.id },
        data: {
          lastStatusCheckAt: checkedAt,
          metadata: {
            ...currentMetadata,
            lastStatusPoll: {
              checkedAt: checkedAt.toISOString(),
              statusAvailable: false,
              reason: "PROVIDER_MESSAGE_ID_MISSING"
            },
            providerDeliveryRequired: this.isProviderDeliveryRequired(),
            operationalDeliveryReady: false,
            deliveryReadinessReason: "PROVIDER_MESSAGE_ID_MISSING"
          } as Prisma.InputJsonValue
        }
      });

      const events = await this.emailEventService.createMany(dispatch.id, source, [
        {
          eventType: "STATUS_POLLED",
          payload: {
            checkedAt: checkedAt.toISOString(),
            statusAvailable: false,
            reason: "PROVIDER_MESSAGE_ID_MISSING"
          }
        }
      ]);

      return {
        dispatch: this.mapDispatch(updated),
        events: events.map((event) => this.mapEvent(event)),
        providerStatus: null,
        providerMessageId: null,
        providerHttpStatus: null,
        statusAvailable: false
      };
    }

    const response = await this.locawebSmtpClient.getMessageStatus(providerMessageId);
    const nextStatus = this.mapProviderStatus(response.status);
    const providerDeliveryStage = this.mapProviderDeliveryStage(response.status);
    const deliveryConfirmed = providerDeliveryStage === "PROVIDER_DELIVERED";
    const inboxConfirmed = currentMetadata.inboxConfirmed === true;
    const attachmentInboxConfirmed = currentMetadata.attachmentInboxConfirmed === true;
    const readiness = this.buildOperationalDeliveryReadiness({
      providerDeliveryStage,
      inboxConfirmed,
      attachmentInboxConfirmed
    });
    const sanitizedProviderResponse = this.sanitizeProviderResponse(response.rawResponse);
    const updated = await this.prisma.emailDispatch.update({
      where: { id: dispatch.id },
      data: {
        status: nextStatus ?? dispatch.status,
        providerHttpStatus: response.httpStatus,
        lastStatusCheckAt: checkedAt,
        metadata: {
          ...currentMetadata,
          lastStatusPoll: {
            checkedAt: checkedAt.toISOString(),
            statusAvailable: response.found,
            providerStatus: response.status,
            providerDeliveryStage,
            providerHttpStatus: response.httpStatus,
            rawResponse: sanitizedProviderResponse
          },
          providerDeliveryStage,
          providerAccepted: true,
          deliveryConfirmed,
          inboxConfirmed,
          attachmentInboxConfirmed,
          providerDeliveryRequired: this.isProviderDeliveryRequired(),
          operationalDeliveryReady: readiness.ready,
          deliveryReadinessReason: readiness.reason,
          inboxDeliveryStatus: deliveryConfirmed ? "PROVIDER_CONFIRMED" : "UNKNOWN",
          attachmentInboxStatus: "UNKNOWN"
        } as Prisma.InputJsonValue
      }
    });

    const events = await this.emailEventService.createMany(dispatch.id, source, [
      {
        eventType: "STATUS_POLLED",
        providerMessageId,
          payload: {
            checkedAt: checkedAt.toISOString(),
            statusAvailable: response.found,
            providerStatus: response.status,
            providerDeliveryStage,
            providerHttpStatus: response.httpStatus,
            rawResponse: sanitizedProviderResponse
          }
      }
    ]);

    return {
      dispatch: this.mapDispatch(updated),
      events: events.map((event) => this.mapEvent(event)),
      providerStatus: response.status ?? null,
      providerMessageId,
      providerHttpStatus: response.httpStatus,
      statusAvailable: response.found
    };
  }

  private mapProviderStatus(status: string | null | undefined) {
    switch ((status ?? "").trim().toLowerCase()) {
      case "accepted":
      case "aceito":
      case "queued":
      case "enfileirado":
      case "sent":
      case "enviado":
        return EMAIL_DISPATCH_STATUSES.ACCEPTED;
      case "delivered":
      case "entregue":
        return EMAIL_DISPATCH_STATUSES.DELIVERED;
      case "opened":
      case "aberto":
        return EMAIL_DISPATCH_STATUSES.OPENED;
      case "bounce":
      case "bounced":
      case "rejeitado":
      case "recusado":
      case "error":
      case "errors":
        return EMAIL_DISPATCH_STATUSES.BOUNCED;
      default:
        return null;
    }
  }

  private mapProviderDeliveryStage(status: string | null | undefined) {
    switch ((status ?? "").trim().toLowerCase()) {
      case "accepted":
      case "aceito":
        return "PROVIDER_ACCEPTED";
      case "queued":
      case "enfileirado":
        return "PROVIDER_QUEUED";
      case "sent":
      case "enviado":
        return "PROVIDER_SENT";
      case "delivered":
      case "entregue":
        return "PROVIDER_DELIVERED";
      case "bounce":
      case "bounced":
        return "PROVIDER_BOUNCED";
      case "rejected":
      case "rejeitado":
      case "recusado":
        return "PROVIDER_REJECTED";
      case "dropped":
      case "descartado":
        return "PROVIDER_DROPPED";
      case "error":
      case "errors":
        return "PROVIDER_REJECTED";
      default:
        return "PROVIDER_STATUS_UNKNOWN";
    }
  }

  private sanitizeProviderResponse(rawResponse: unknown) {
    const root = this.asRecord(rawResponse);
    const data = this.asRecord(root.data);
    const attributes = this.asRecord(data.attributes);
    const headers = this.asRecord(attributes.headers);
    const body = typeof attributes.body === "string" ? attributes.body : "";

    return {
      id: data.id ?? null,
      links: this.asRecord(root.links),
      from: typeof attributes.from === "string" ? this.maskEmail(attributes.from) : null,
      to: this.maskEmailArray(attributes.to),
      cc: this.maskEmailArray(attributes.cc),
      bcc: this.maskEmailArray(attributes.bcc),
      subject: typeof attributes.subject === "string" ? attributes.subject : null,
      status: typeof attributes.status === "string" ? attributes.status : null,
      response: attributes.response ?? null,
      bouncedRecipientsCount: Array.isArray(attributes.bounced_recipients) ? attributes.bounced_recipients.length : 0,
      bodySummary: {
        length: body.length,
        hasMultipartMixed: /multipart\/mixed/i.test(String(headers["Content-Type"] ?? headers["content-type"] ?? "")),
        hasAttachmentDisposition: /Content-Disposition:\s*attachment/i.test(body),
        containsBase64Payload: /Content-Transfer-Encoding:\s*base64/i.test(body)
      },
      headers: {
        "Content-Type": headers["Content-Type"] ?? headers["content-type"] ?? null,
        "MIME-Version": headers["MIME-Version"] ?? headers["mime-version"] ?? null,
        "x-email-mode": headers["x-email-mode"] ?? null,
        "x-fiscal-test-kind": headers["x-fiscal-test-kind"] ?? null
      }
    };
  }

  private isProviderDeliveryRequired() {
    return (process.env.EMAIL_PROVIDER_DELIVERY_REQUIRED ?? "true").trim().toLowerCase() === "true";
  }

  private buildOperationalDeliveryReadiness(input: {
    providerDeliveryStage: string;
    inboxConfirmed: boolean;
    attachmentInboxConfirmed: boolean;
  }) {
    if (input.inboxConfirmed && input.attachmentInboxConfirmed) {
      return {
        ready: true,
        reason: "INBOX_AND_ATTACHMENT_CONFIRMED"
      };
    }

    if (input.providerDeliveryStage === "PROVIDER_SENT" || input.providerDeliveryStage === "PROVIDER_DELIVERED") {
      return {
        ready: false,
        reason: "INBOX_AND_ATTACHMENT_CONFIRMATION_PENDING"
      };
    }

    if (input.providerDeliveryStage === "PROVIDER_QUEUED") {
      return {
        ready: false,
        reason: "PROVIDER_STILL_QUEUED"
      };
    }

    if (input.providerDeliveryStage === "PROVIDER_ACCEPTED") {
      return {
        ready: false,
        reason: "PROVIDER_ACCEPTED_NOT_SENT"
      };
    }

    return {
      ready: false,
      reason: "PROVIDER_DELIVERY_NOT_CONFIRMED"
    };
  }

  private maskEmailArray(value: unknown) {
    return Array.isArray(value) ? value.map((entry) => this.maskEmail(String(entry))) : [];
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

  private asRecord(value: unknown) {
    return (value as Record<string, unknown> | null) ?? {};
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

  private asStringArray(value: unknown) {
    return Array.isArray(value) ? value.map((entry) => String(entry)) : [];
  }
}
