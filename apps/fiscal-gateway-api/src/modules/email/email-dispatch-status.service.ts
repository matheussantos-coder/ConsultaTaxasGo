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

    if (!providerMessageId) {
      const updated = await this.prisma.emailDispatch.update({
        where: { id: dispatch.id },
        data: {
          lastStatusCheckAt: checkedAt,
          metadata: {
            ...this.asRecord(dispatch.metadata),
            lastStatusPoll: {
              checkedAt: checkedAt.toISOString(),
              statusAvailable: false,
              reason: "PROVIDER_MESSAGE_ID_MISSING"
            }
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
    const updated = await this.prisma.emailDispatch.update({
      where: { id: dispatch.id },
      data: {
        status: nextStatus ?? dispatch.status,
        providerHttpStatus: response.httpStatus,
        lastStatusCheckAt: checkedAt,
        metadata: {
          ...this.asRecord(dispatch.metadata),
          lastStatusPoll: {
            checkedAt: checkedAt.toISOString(),
            statusAvailable: response.found,
            providerStatus: response.status,
            providerHttpStatus: response.httpStatus,
            rawResponse: this.asRecord(response.rawResponse)
          }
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
            providerHttpStatus: response.httpStatus,
            rawResponse: this.asRecord(response.rawResponse)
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
      case "queued":
      case "sent":
        return EMAIL_DISPATCH_STATUSES.ACCEPTED;
      case "delivered":
        return EMAIL_DISPATCH_STATUSES.DELIVERED;
      case "opened":
        return EMAIL_DISPATCH_STATUSES.OPENED;
      case "bounce":
      case "bounced":
      case "error":
      case "errors":
        return EMAIL_DISPATCH_STATUSES.BOUNCED;
      default:
        return null;
    }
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
