import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  NotFoundException
} from "@nestjs/common";
import { createHash } from "crypto";
import path from "path";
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
import { buildLocawebBody } from "./locaweb-mime-message.util";
import { EmailAttachmentDeliveryService } from "./email-attachment-delivery.service";

@Injectable()
export class EmailDispatchSenderService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly emailEventService: EmailEventService,
    private readonly locawebSmtpClient: LocawebSmtpClient,
    private readonly attachmentDeliveryService: EmailAttachmentDeliveryService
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
    if (!testModeApplied && !this.allowRealRecipients()) {
      throw new BadRequestException("BLOCKED_REAL_RECIPIENTS_NOT_ALLOWED");
    }
    const effectiveRecipients = testModeApplied
      ? [this.getRequiredTestRecipient()]
      : this.asStringArray(dispatch.toEmails);
    if (!testModeApplied) {
      this.assertRealRecipientsAllowlisted(effectiveRecipients);
    }
    const effectiveFromEmail = this.resolveFromAddress(dispatch.fromEmail);
    const source = process.env.SERVICE_NAME_API ?? "fiscal-gateway-api";
    const deliveryPlan = this.attachmentDeliveryService.buildDeliveryPlan({
      dispatchId: dispatch.id,
      tenantId: input.tenantId,
      workspaceId: input.workspaceId,
      clientId: dispatch.clientId,
      consultationId: dispatch.consultationId,
      attachments: dispatch.attachments.map((attachment) => ({
        id: attachment.id,
        fileName: attachment.fileName,
        filePath: attachment.filePath,
        mimeType: attachment.mimeType
      }))
    });

    await this.emailEventService.createMany(dispatch.id, source, [
      {
        eventType: "PROVIDER_REQUESTED",
        payload: {
          deliveryMode,
          testModeApplied,
          fromEmail: this.maskEmail(effectiveFromEmail),
          effectiveRecipients: effectiveRecipients.map((recipient) => this.maskEmail(recipient)),
          attachmentSupport: process.env.LOCAWEB_SMTP_ATTACHMENT_SUPPORT ?? "false",
          attachmentsCount: dispatch.attachments.length,
          attachmentDeliveryMode: deliveryPlan.deliveryMode,
          attachmentDeliveryValidated: deliveryPlan.deliveryValidated,
          attachmentPayloadValidated: deliveryPlan.deliveryValidated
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
            originalRecipients: this.asStringArray(dispatch.toEmails),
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

    if (deliveryPlan.blockingReason) {
      throw new BadRequestException(deliveryPlan.blockingReason);
    }

    if (!process.env.LOCAWEB_SMTP_TOKEN?.trim()) {
      throw new BadRequestException("BLOCKED_MISSING_LOCAWEB_TOKEN");
    }

    try {
      const formattedBody = await buildLocawebBody({
        bodyText: dispatch.bodyText,
        bodyHtml: dispatch.bodyHtml,
        attachments: this.providerSupportsAttachments()
          ? dispatch.attachments
              .filter((attachment) => attachment.mimeType === "application/pdf")
              .map((attachment) => ({
                fileName: attachment.fileName,
                filePath: attachment.filePath,
                mimeType: attachment.mimeType
              }))
          : []
      });
      const providerHeaders: Record<string, string> = {
        ...formattedBody.headers,
        ...((dispatch.headers as Record<string, string> | null) ?? {}),
        "x-email-mode": "real-gated"
      };
      const providerRequestAudit = this.buildProviderRequestAudit({
        dispatch,
        effectiveFromEmail,
        effectiveRecipients,
        providerHeaders,
        formattedBody
      });

      const response = await this.locawebSmtpClient.sendMessage({
        from: effectiveFromEmail,
        to: effectiveRecipients,
        subject: dispatch.subject,
        body: formattedBody.body,
        cc: [],
        bcc: [],
        headers: providerHeaders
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
          metadata: this.buildUpdatedMetadata({
            current: (dispatch.metadata as Record<string, unknown> | null) ?? {},
            effectiveRecipients,
            originalRecipients: this.asStringArray(dispatch.toEmails),
            attachmentSupport: process.env.LOCAWEB_SMTP_ATTACHMENT_SUPPORT ?? "true",
            providerAttachmentMode: this.providerSupportsAttachments() && dispatch.attachments.length > 0 ? "mime-multipart" : "body-only",
            attachmentDeliveryMode: deliveryPlan.deliveryMode,
            attachmentDeliveryValidated: deliveryPlan.deliveryValidated,
            providerRequestAudit,
            providerResponseAudit: this.buildProviderResponseAudit(response),
            realSendAt: new Date().toISOString()
          })
        }
      });

      if (dispatch.attachments.length) {
        await this.prisma.emailAttachment.updateMany({
          where: {
            emailDispatchId: dispatch.id
          },
          data: {
            attachStatus: this.providerSupportsAttachments()
              ? EMAIL_ATTACHMENT_STATUSES.SENT
              : EMAIL_ATTACHMENT_STATUSES.LINKED_ONLY
          }
        });
      }

      const events = await this.emailEventService.createMany(dispatch.id, source, [
        {
          eventType: "PROVIDER_ACCEPTED",
          providerMessageId: response.providerMessageId ?? null,
          payload: {
            providerAccepted: true,
            httpStatus: response.httpStatus,
            locationHeader: response.locationHeader ?? null,
            effectiveRecipients: effectiveRecipients.map((recipient) => this.maskEmail(recipient)),
            providerDeliveryStage: "PROVIDER_ACCEPTED"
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

      if (dispatch.attachments.length) {
        await this.prisma.emailAttachment.updateMany({
          where: {
            emailDispatchId: dispatch.id
          },
          data: {
            attachStatus: EMAIL_ATTACHMENT_STATUSES.FAILED
          }
        });
      }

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
    const mode = (process.env.EMAIL_DELIVERY_MODE ?? EMAIL_DELIVERY_MODES.DRY_RUN).trim().toLowerCase();
    if (mode === EMAIL_DELIVERY_MODES.REAL) {
      return EMAIL_DELIVERY_MODES.REAL;
    }

    return EMAIL_DELIVERY_MODES.DRY_RUN;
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

  private allowRealRecipients() {
    return (process.env.EMAIL_ALLOW_REAL_RECIPIENTS ?? "false").trim().toLowerCase() === "true";
  }

  private getRealRecipientAllowlist() {
    return (process.env.EMAIL_REAL_RECIPIENT_ALLOWLIST ?? "")
      .split(",")
      .map((value) => value.trim().toLowerCase())
      .filter(Boolean);
  }

  private assertRealRecipientsAllowlisted(recipients: string[]) {
    const allowlist = this.getRealRecipientAllowlist();
    if (!allowlist.length) {
      throw new BadRequestException("BLOCKED_REAL_RECIPIENT_ALLOWLIST_NOT_CONFIGURED");
    }

    const disallowed = recipients
      .map((recipient) => recipient.trim().toLowerCase())
      .filter((recipient) => recipient.length > 0 && !allowlist.includes(recipient));

    if (disallowed.length) {
      throw new BadRequestException("BLOCKED_REAL_RECIPIENT_NOT_ALLOWLISTED");
    }
  }

  private providerSupportsAttachments() {
    return this.attachmentDeliveryService.providerSupportsAttachments();
  }

  private buildUpdatedMetadata(input: {
    current: Record<string, unknown>;
    effectiveRecipients: string[];
    originalRecipients: string[];
    attachmentSupport: string;
    providerAttachmentMode: string;
    attachmentDeliveryMode: string;
    attachmentDeliveryValidated: boolean;
    providerRequestAudit: Record<string, unknown>;
    providerResponseAudit: Record<string, unknown>;
    realSendAt: string;
  }) {
    const inboxConfirmed = input.current.inboxConfirmed === true;
    const attachmentInboxConfirmed = input.current.attachmentInboxConfirmed === true;
    const readiness = this.buildOperationalDeliveryReadiness({
      providerDeliveryStage: "PROVIDER_ACCEPTED",
      inboxConfirmed,
      attachmentInboxConfirmed
    });
    const next: Record<string, unknown> = {
      ...input.current,
      effectiveRecipients: input.effectiveRecipients,
      originalRecipients: input.originalRecipients,
      attachmentSupport: input.attachmentSupport,
      providerAttachmentMode: input.providerAttachmentMode,
      attachmentDeliveryMode: input.attachmentDeliveryMode,
      attachmentDeliveryValidated: input.attachmentDeliveryValidated,
      attachmentPayloadValidated: input.attachmentDeliveryValidated,
      attachmentInboxConfirmed,
      providerAccepted: true,
      deliveryConfirmed: false,
      inboxConfirmed,
      providerDeliveryRequired: this.isProviderDeliveryRequired(),
      operationalDeliveryReady: readiness.ready,
      deliveryReadinessReason: readiness.reason,
      providerSubmitStatus: "SENT",
      inboxDeliveryStatus: "UNKNOWN",
      attachmentInboxStatus: "UNKNOWN",
      providerDeliveryStage: "PROVIDER_ACCEPTED",
      providerRequestAudit: input.providerRequestAudit,
      providerResponseAudit: input.providerResponseAudit,
      realSendAt: input.realSendAt
    };

    const hadLegacyReason = typeof next.attachmentDeliveryLegacyReason === "string" && next.attachmentDeliveryLegacyReason.length > 0;
    const attachmentRetestedSuccessfully =
      input.attachmentDeliveryValidated
      && input.attachmentDeliveryMode === "attachment"
      && input.providerAttachmentMode === "mime-multipart";

    if (hadLegacyReason && attachmentRetestedSuccessfully) {
      next.attachmentDeliveryLegacyHistory = {
        previousReason: next.attachmentDeliveryLegacyReason,
        clearedAt: input.realSendAt
      };
      delete next.attachmentDeliveryLegacyReason;
      next.attachmentDeliveryRetestedAt = input.realSendAt;
      next.attachmentDeliveryRetestResult = "attachment_sent";
    }

    return next as Prisma.InputJsonValue;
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

  private buildProviderRequestAudit(input: {
    dispatch: {
      subject: string;
      attachments: Array<{
        fileName: string;
        mimeType: string;
        checksum: string | null;
        sizeBytes: number | null;
      }>;
    };
    effectiveFromEmail: string;
    effectiveRecipients: string[];
    providerHeaders: Record<string, string>;
    formattedBody: { body: string; headers: Record<string, string> };
  }) {
    const providerPayload = {
      from: input.effectiveFromEmail,
      to: input.effectiveRecipients,
      subject: input.dispatch.subject,
      body: input.formattedBody.body,
      cc: [],
      bcc: [],
      headers: input.providerHeaders
    };
    const contentType = input.providerHeaders["Content-Type"] ?? input.providerHeaders["content-type"] ?? null;

    return {
      providerName: "locaweb",
      requestUrl: `${process.env.LOCAWEB_SMTP_API_BASE_URL ?? "https://api.smtplw.com.br"}/v1/messages`,
      requestMethod: "POST",
      allowedHeaders: Object.keys(input.providerHeaders).sort(),
      fromEmail: this.maskEmail(input.effectiveFromEmail),
      effectiveRecipients: input.effectiveRecipients.map((recipient) => this.maskEmail(recipient)),
      subject: input.dispatch.subject,
      payloadBytes: Buffer.byteLength(JSON.stringify(providerPayload), "utf8"),
      mimeBoundaryPresent: typeof contentType === "string" && /boundary=/i.test(contentType),
      contentType,
      contentTypeMultipartMixed: typeof contentType === "string" && /multipart\/mixed/i.test(contentType),
      contentDispositionAttachmentPresent: /Content-Disposition:\s*attachment/i.test(input.formattedBody.body),
      attachments: input.dispatch.attachments.map((attachment) => ({
        fileName: path.basename(attachment.fileName),
        mimeType: attachment.mimeType,
        sizeBytes: attachment.sizeBytes ?? null,
        sha256: attachment.checksum ?? this.hashText(`${attachment.fileName}:${attachment.mimeType}`)
      }))
    };
  }

  private buildProviderResponseAudit(response: {
    httpStatus: number;
    accepted: boolean;
    locationHeader?: string | null;
    providerMessageId?: string | null;
    rawResponse?: unknown;
  }) {
    return {
      providerAccepted: response.accepted,
      httpStatus: response.httpStatus,
      locationHeader: response.locationHeader ?? null,
      providerMessageId: response.providerMessageId ?? null,
      rawResponse: this.sanitizeProviderResponse(response.rawResponse)
    };
  }

  private sanitizeProviderResponse(rawResponse: unknown) {
    const response = this.asRecord(rawResponse);
    const data = this.asRecord(response.data);
    const attributes = this.asRecord(data.attributes);

    return {
      id: data.id ?? null,
      status: typeof attributes.status === "string" ? attributes.status : null,
      subject: typeof attributes.subject === "string" ? attributes.subject : null,
      from: typeof attributes.from === "string" ? this.maskEmail(attributes.from) : null,
      to: this.maskEmailArray(attributes.to),
      cc: this.maskEmailArray(attributes.cc),
      bcc: this.maskEmailArray(attributes.bcc),
      response: attributes.response ?? null,
      links: this.asRecord(data.links)
    };
  }

  private maskEmailArray(value: unknown) {
    return Array.isArray(value) ? value.map((entry) => this.maskEmail(String(entry))) : [];
  }

  private asRecord(value: unknown) {
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  }

  private hashText(value: string) {
    return createHash("sha256").update(value).digest("hex");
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
