import { Injectable, NotFoundException } from "@nestjs/common";
import {
  EMAIL_ATTACHMENT_STATUSES,
  EMAIL_CHANNELS,
  EMAIL_DISPATCH_STATUSES,
  type EmailDispatchResult
} from "@fiscal/shared";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { ClientsService } from "../clients/clients.service";
import { EmailRecipientResolver } from "./email-recipient-resolver.service";
import { EmailTemplateService } from "./email-template.service";
import { EmailAttachmentResolver } from "./email-attachment-resolver.service";
import { EmailEventService } from "./email-event.service";
import { CreateEmailDispatchDryRunDto } from "../../domains/email/dto/create-email-dispatch-dry-run.dto";

@Injectable()
export class EmailDispatchService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clientsService: ClientsService,
    private readonly recipientResolver: EmailRecipientResolver,
    private readonly templateService: EmailTemplateService,
    private readonly attachmentResolver: EmailAttachmentResolver,
    private readonly emailEventService: EmailEventService
  ) {}

  async createDryRun(
    dto: CreateEmailDispatchDryRunDto,
    context: { tenantId: string; workspaceId: string; correlationId: string }
  ): Promise<EmailDispatchResult> {
    await this.clientsService.ensureClient(dto.clientId, context);

    const consultation = await this.prisma.consultation.findFirst({
      where: {
        id: dto.consultationId,
        tenantId: context.tenantId,
        workspaceId: context.workspaceId
      }
    });

    if (!consultation) {
      throw new NotFoundException("Consulta nao encontrada");
    }

    const recipient = await this.recipientResolver.resolve(dto.clientId);
    const renderTemplate = (this.templateService as EmailTemplateService & {
      render?: (input: {
        clientId: string;
        consultationId: string;
        templateKey: string;
        tenantId: string;
        workspaceId: string;
      }) => Promise<Awaited<ReturnType<EmailTemplateService["renderMunicipalDebtsFound"]>>>;
    }).render;

    const rendered = await (renderTemplate
      ? renderTemplate.call(this.templateService, {
        clientId: dto.clientId,
        consultationId: dto.consultationId,
        templateKey: dto.templateKey,
        tenantId: context.tenantId,
        workspaceId: context.workspaceId
      })
      : this.templateService.renderMunicipalDebtsFound({
        clientId: dto.clientId,
        consultationId: dto.consultationId,
        templateKey: dto.templateKey,
        tenantId: context.tenantId,
        workspaceId: context.workspaceId
      }));
    const resolvedAttachments = await this.attachmentResolver.resolve({
      consultationId: dto.consultationId,
      tenantId: context.tenantId,
      workspaceId: context.workspaceId,
      includeAttachments: dto.includeAttachments
    });

    const providerAccount = await this.prisma.clientProviderAccount.findFirst({
      where: {
        tenantId: context.tenantId,
        workspaceId: context.workspaceId,
        clientId: dto.clientId,
        providerId: consultation.providerId,
        municipalRegistration: consultation.municipalRegistration
      }
    });

    const dispatch = await this.prisma.emailDispatch.create({
      data: {
        tenantId: context.tenantId,
        workspaceId: context.workspaceId,
        clientId: dto.clientId,
        consultationId: consultation.id,
        providerId: consultation.providerId,
        clientProviderAccountId: providerAccount?.id,
        correlationId: context.correlationId,
        channel: EMAIL_CHANNELS.EMAIL,
        templateKey: rendered.templateKey,
        subject: rendered.subject,
        bodyText: rendered.bodyText,
        bodyHtml: rendered.bodyHtml,
        fromEmail:
          process.env.EMAIL_FROM_ADDRESS?.trim() ||
          process.env.EMAIL_DRY_RUN_FROM?.trim() ||
          "dry-run@fiscal.local",
        toEmails: recipient.toEmails,
        ccEmails: recipient.ccEmails,
        bccEmails: recipient.bccEmails,
        headers: {
          "x-email-mode": "dry-run"
        },
        status: EMAIL_DISPATCH_STATUSES.READY,
        providerName: "locaweb-smtp-dry-run",
        requestedAt: new Date(),
        metadata: {
          recipient: recipient.metadata ?? null,
          template: rendered.metadata ?? null,
          includeAttachments: dto.includeAttachments,
          attachmentSupport: "unconfirmed"
        } as Prisma.InputJsonValue
      }
    });

    const attachments = await Promise.all(
      resolvedAttachments.attachments.map((attachment) =>
        this.prisma.emailAttachment.create({
          data: {
            emailDispatchId: dispatch.id,
            consultationEvidenceId: attachment.consultationEvidenceId,
            sourceType: attachment.sourceType,
            fileName: attachment.fileName,
            filePath: attachment.filePath,
            mimeType: attachment.mimeType,
            checksum: attachment.checksum ?? null,
            sizeBytes: attachment.sizeBytes ?? null,
            attachIntent: attachment.attachIntent,
            attachStatus:
              process.env.LOCAWEB_SMTP_ATTACHMENT_SUPPORT === "true"
                ? attachment.attachStatus
                : EMAIL_ATTACHMENT_STATUSES.SKIPPED_BY_PROVIDER_LIMITATION,
            metadata: attachment.metadata as Prisma.InputJsonValue | undefined
          }
        })
      )
    );

    const events = await this.emailEventService.createMany(
      dispatch.id,
      process.env.SERVICE_NAME_API ?? "fiscal-gateway-api",
      [
        {
          eventType: "DISPATCH_CREATED",
          payload: {
            status: dispatch.status,
            templateKey: dispatch.templateKey
          }
        },
        {
          eventType: "RECIPIENT_RESOLVED",
          payload: {
            toEmails: recipient.toEmails,
            contactId: recipient.primaryContactId
          }
        },
        ...(attachments.length
          ? [
              {
                eventType: "ATTACHMENT_LINKED" as const,
                payload: {
                  count: attachments.length
                }
              }
            ]
          : []),
        {
          eventType: "DRY_RUN_CREATED",
          payload: {
            providerName: dispatch.providerName,
            includeAttachments: dto.includeAttachments
          }
        }
      ]
    );

    return {
      dispatch: this.mapDispatch(dispatch),
      attachments: attachments.map((attachment) => ({
        ...attachment,
        consultationEvidenceId: attachment.consultationEvidenceId ?? null,
        checksum: attachment.checksum ?? null,
        sizeBytes: attachment.sizeBytes ?? null,
        providerAttachmentRef: attachment.providerAttachmentRef ?? null,
        metadata: (attachment.metadata as Record<string, unknown> | null) ?? null,
        createdAt: attachment.createdAt.toISOString()
      })),
      events: events.map((event) => ({
        ...event,
        providerMessageId: event.providerMessageId ?? null,
        payload: (event.payload as Record<string, unknown> | null) ?? null,
        eventAt: event.eventAt.toISOString(),
        createdAt: event.createdAt.toISOString()
      }))
    };
  }

  async listHistory(
    filters: {
      clientId?: string;
      consultationId?: string;
      status?: string;
      providerMessageId?: string;
    },
    context: { tenantId: string; workspaceId: string }
  ) {
    const dispatches = await this.prisma.emailDispatch.findMany({
      where: {
        tenantId: context.tenantId,
        workspaceId: context.workspaceId,
        ...(filters.clientId ? { clientId: filters.clientId } : {}),
        ...(filters.consultationId ? { consultationId: filters.consultationId } : {}),
        ...(filters.status ? { status: filters.status as any } : {}),
        ...(filters.providerMessageId ? { providerMessageId: filters.providerMessageId } : {})
      },
      include: {
        attachments: {
          orderBy: {
            createdAt: "asc"
          }
        },
        events: {
          orderBy: {
            eventAt: "asc"
          }
        },
        client: {
          select: {
            id: true,
            name: true,
            document: true,
            documentType: true
          }
        },
        consultation: {
          select: {
            id: true,
            status: true,
            providerId: true,
            municipalRegistration: true,
            requestedAt: true,
            correlationId: true
          }
        }
      },
      orderBy: {
        createdAt: "desc"
      }
    });

    return dispatches.map((dispatch) => this.mapDispatchHistory(dispatch));
  }

  async getHistoryById(id: string, context: { tenantId: string; workspaceId: string }) {
    const dispatch = await this.prisma.emailDispatch.findFirst({
      where: {
        id,
        tenantId: context.tenantId,
        workspaceId: context.workspaceId
      },
      include: {
        attachments: {
          orderBy: {
            createdAt: "asc"
          }
        },
        events: {
          orderBy: {
            eventAt: "asc"
          }
        },
        client: {
          select: {
            id: true,
            name: true,
            document: true,
            documentType: true
          }
        },
        consultation: {
          select: {
            id: true,
            status: true,
            providerId: true,
            municipalRegistration: true,
            requestedAt: true,
            correlationId: true
          }
        }
      }
    });

    if (!dispatch) {
      throw new NotFoundException("Email dispatch nao encontrado");
    }

    return this.mapDispatchHistory(dispatch);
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
      toEmails: Array.isArray(dispatch.toEmails) ? (dispatch.toEmails as string[]) : [],
      ccEmails: Array.isArray(dispatch.ccEmails) ? (dispatch.ccEmails as string[]) : [],
      bccEmails: Array.isArray(dispatch.bccEmails) ? (dispatch.bccEmails as string[]) : [],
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

  private mapDispatchHistory(dispatch: {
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
    attachments: Array<{
      id: string;
      emailDispatchId: string;
      consultationEvidenceId: string | null;
      sourceType: string;
      fileName: string;
      filePath: string;
      mimeType: string;
      checksum: string | null;
      sizeBytes: number | null;
      attachIntent: string;
      attachStatus: string;
      providerAttachmentRef: string | null;
      metadata: unknown;
      createdAt: Date;
    }>;
    events: Array<{
      id: string;
      emailDispatchId: string;
      providerMessageId: string | null;
      eventType: string;
      eventAt: Date;
      source: string;
      payload: unknown;
      createdAt: Date;
    }>;
    client: {
      id: string;
      name: string;
      document: string;
      documentType: string;
    };
    consultation: {
      id: string;
      status: string;
      providerId: string;
      municipalRegistration: string;
      requestedAt: Date;
      correlationId: string;
    } | null;
  }) {
    return {
      dispatch: this.mapDispatch(dispatch),
      attachments: dispatch.attachments.map((attachment) => ({
        ...attachment,
        sourceType: attachment.sourceType as any,
        attachIntent: attachment.attachIntent as any,
        attachStatus: attachment.attachStatus as any,
        metadata: (attachment.metadata as Record<string, unknown> | null) ?? null,
        createdAt: attachment.createdAt.toISOString()
      })),
      events: dispatch.events.map((event) => ({
        id: event.id,
        emailDispatchId: event.emailDispatchId,
        providerMessageId: event.providerMessageId,
        eventType: event.eventType as any,
        eventAt: event.eventAt.toISOString(),
        source: event.source,
        payload: (event.payload as Record<string, unknown> | null) ?? null,
        createdAt: event.createdAt.toISOString()
      })),
      client: dispatch.client,
      consultation: dispatch.consultation
        ? {
            ...dispatch.consultation,
            requestedAt: dispatch.consultation.requestedAt.toISOString()
          }
        : null
    };
  }
}
