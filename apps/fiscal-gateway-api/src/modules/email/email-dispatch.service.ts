import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import {
  EMAIL_CHANNELS,
  EMAIL_DISPATCH_STATUSES,
  type EmailDispatchResult
} from "@fiscal/shared";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { ClientsService } from "../clients/clients.service";
import { EmailRecipientResolver } from "./email-recipient-resolver.service";
import { EmailTemplateService } from "./email-template.service";
import { EmailEventService } from "./email-event.service";
import { CreateEmailDispatchDryRunDto } from "../../domains/email/dto/create-email-dispatch-dry-run.dto";
import { ManualEmailDispatchConfirmationDto } from "../../domains/email/dto/manual-email-dispatch-confirmation.dto";
import { EmailAutoDispatchConfigService } from "./email-auto-dispatch-config.service";
import { TaxGuideAttachmentResolver } from "./tax-guide-attachment-resolver.service";
import type { TaxEmailAttachment, TaxEmailPayload } from "./email-tax.types";
import { assertClientOperationalEligibility } from "../clients/client-operational-policy.util";
import { EmailAttachmentDeliveryService } from "./email-attachment-delivery.service";

@Injectable()
export class EmailDispatchService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clientsService: ClientsService,
    private readonly recipientResolver: EmailRecipientResolver,
    private readonly templateService: EmailTemplateService,
    private readonly attachmentResolver: TaxGuideAttachmentResolver,
    private readonly attachmentDeliveryService: EmailAttachmentDeliveryService,
    private readonly emailEventService: EmailEventService,
    private readonly config: EmailAutoDispatchConfigService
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
      },
      include: {
        provider: true,
        normalizedDebts: {
          orderBy: {
            dueDate: "asc"
          }
        },
        evidences: {
          orderBy: {
            createdAt: "asc"
          }
        },
        pdfInterceptions: {
          orderBy: {
            createdAt: "asc"
          }
        },
        rawPayloads: {
          orderBy: {
            createdAt: "asc"
          }
        }
      }
    });

    if (!consultation) {
      throw new NotFoundException("Consulta nao encontrada");
    }

    if (this.config.shouldSendOnlyWhenDebts() && !consultation.normalizedDebts.length) {
      throw new BadRequestException("SKIPPED_NO_DEBTS");
    }

    const recipient = await this.recipientResolver.resolve(dto.clientId);
    const client = await this.prisma.client.findFirst({
      where: {
        id: dto.clientId,
        tenantId: context.tenantId,
        workspaceId: context.workspaceId
      }
    });

    if (!client) {
      throw new NotFoundException("Cliente nao encontrado");
    }

    assertClientOperationalEligibility(client, { action: "email-dry-run" });

    const payloadBase = this.buildTaxPayload({
      consultation,
      client
    });
    const resolvedAttachments = await this.attachmentResolver.resolve({
      consultation,
      client,
      debts: payloadBase.debts,
      includeAttachments: dto.includeAttachments
    });
    const attachmentValidations = resolvedAttachments.validations ?? [];
    const payload: TaxEmailPayload = {
      ...payloadBase,
      attachments: resolvedAttachments.attachments.map((attachment): TaxEmailAttachment => ({
        filename: attachment.fileName,
        path: attachment.filePath,
        contentType: "application/pdf",
        providerCode: consultation.provider.code,
        source: String(attachment.metadata?.source) === "generated-guide" ? "generated-guide" : "existing-guide"
      }))
    };

    const hasNonFinalGuidePdf = attachmentValidations.some(
      (validation) => validation.reason === "NON_FINAL_GUIDE_PDF"
    );

    if (hasNonFinalGuidePdf) {
      throw new BadRequestException("BLOCKED_NON_FINAL_GUIDE_PDF");
    }

    if (this.config.requirePdfAttachment() && consultation.normalizedDebts.length > 0 && payload.attachments.length === 0) {
      throw new BadRequestException("BLOCKED_MISSING_PDF_ATTACHMENT");
    }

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
        templateKey: dto.templateKey,
        subject: dto.templateKey,
        bodyText: "PENDING_EMAIL_TEMPLATE_RENDER",
        bodyHtml: "<p>PENDING_EMAIL_TEMPLATE_RENDER</p>",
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
          template: null,
          includeAttachments: dto.includeAttachments,
          recipientOriginal: recipient.toEmails,
          recipientEffective: this.config.isTestModeEnabled()
            ? [this.config.getTestRecipient()].filter((value): value is string => Boolean(value))
            : recipient.toEmails,
          consultationProviderCode: consultation.provider.code,
          consultationProviderName: consultation.provider.name,
          debtsCount: consultation.normalizedDebts.length,
          totalAmount: payload.totalAmount,
          attachmentsCount: payload.attachments.length,
          attachmentsValidation: attachmentValidations,
          attachmentSupport: process.env.LOCAWEB_SMTP_ATTACHMENT_SUPPORT ?? "true",
          providerDeliveryRequired: this.config.isProviderDeliveryRequired(),
          operationalDeliveryReady: false,
          deliveryReadinessReason: "DISPATCH_NOT_SENT"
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
            attachStatus: attachment.attachStatus,
            metadata: attachment.metadata as Prisma.InputJsonValue | undefined
          }
        })
      )
    );

    const deliveryPlan = this.attachmentDeliveryService.buildDeliveryPlan({
      dispatchId: dispatch.id,
      tenantId: context.tenantId,
      workspaceId: context.workspaceId,
      clientId: dto.clientId,
      consultationId: consultation.id,
      attachments: attachments.map((attachment) => ({
        id: attachment.id,
        fileName: attachment.fileName,
        filePath: attachment.filePath,
        mimeType: attachment.mimeType
      }))
    });

    if (deliveryPlan.blockingReason) {
      await this.prisma.emailDispatch.delete({
        where: { id: dispatch.id }
      });
      throw new BadRequestException(deliveryPlan.blockingReason);
    }

    const renderedPayload: TaxEmailPayload = {
      ...payload,
      attachments: payload.attachments.map((attachment, index) => ({
        ...attachment,
        downloadUrl: deliveryPlan.secureLinks[index]?.url,
        downloadExpiresAt: deliveryPlan.secureLinks[index]?.expiresAt
      })),
      attachmentDeliveryMode: deliveryPlan.deliveryMode,
      attachmentDeliveryValidated: deliveryPlan.deliveryValidated
    };

    const rendered = await this.templateService.renderOperationTemplateFromPayload({
      templateKey: dto.templateKey,
      tenantId: context.tenantId,
      workspaceId: context.workspaceId,
      payload: renderedPayload,
      testModeEnabled: this.config.isTestModeEnabled()
    });

    const finalDispatch = await this.prisma.emailDispatch.update({
      where: { id: dispatch.id },
      data: {
        templateKey: rendered.templateKey,
        subject: rendered.subject,
        bodyText: rendered.bodyText,
        bodyHtml: rendered.bodyHtml,
        metadata: {
          recipient: recipient.metadata ?? null,
          template: rendered.metadata ?? null,
          includeAttachments: dto.includeAttachments,
          recipientOriginal: recipient.toEmails,
          recipientEffective: this.config.isTestModeEnabled()
            ? [this.config.getTestRecipient()].filter((value): value is string => Boolean(value))
            : recipient.toEmails,
          consultationProviderCode: consultation.provider.code,
          consultationProviderName: consultation.provider.name,
          debtsCount: consultation.normalizedDebts.length,
          totalAmount: payload.totalAmount,
          attachmentsCount: payload.attachments.length,
          attachmentsValidation: attachmentValidations,
          attachmentSupport: process.env.LOCAWEB_SMTP_ATTACHMENT_SUPPORT ?? "true",
          attachmentDeliveryMode: deliveryPlan.deliveryMode,
          attachmentDeliveryValidated: deliveryPlan.deliveryValidated,
          providerDeliveryRequired: this.config.isProviderDeliveryRequired(),
          operationalDeliveryReady: false,
          deliveryReadinessReason: "DISPATCH_NOT_SENT",
          secureLinkDeliveryAvailable: deliveryPlan.secureLinkDeliveryAvailable,
          secureLinkExternallyReachable: deliveryPlan.secureLinkExternallyReachable,
          secureLinks: deliveryPlan.secureLinks.map((link) => ({
            attachmentId: link.attachmentId,
            fileName: link.fileName,
            expiresAt: link.expiresAt
          }))
        } as Prisma.InputJsonValue
      }
    });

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
                  count: attachments.length,
                  deliveryMode: deliveryPlan.deliveryMode,
                  secureLinksCount: deliveryPlan.secureLinks.length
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
      dispatch: this.mapDispatch(finalDispatch),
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

  async simulateDryRun(
    dto: CreateEmailDispatchDryRunDto,
    context: { tenantId: string; workspaceId: string; correlationId: string }
  ) {
    await this.clientsService.ensureClient(dto.clientId, context);

    const consultation = await this.prisma.consultation.findFirst({
      where: {
        id: dto.consultationId,
        tenantId: context.tenantId,
        workspaceId: context.workspaceId
      },
      include: {
        provider: true,
        normalizedDebts: {
          orderBy: {
            dueDate: "asc"
          }
        },
        evidences: {
          orderBy: {
            createdAt: "asc"
          }
        },
        pdfInterceptions: {
          orderBy: {
            createdAt: "asc"
          }
        },
        rawPayloads: {
          orderBy: {
            createdAt: "asc"
          }
        }
      }
    });

    if (!consultation) {
      throw new NotFoundException("Consulta nao encontrada");
    }

    if (this.config.shouldSendOnlyWhenDebts() && !consultation.normalizedDebts.length) {
      throw new BadRequestException("SKIPPED_NO_DEBTS");
    }

    const recipient = await this.recipientResolver.resolve(dto.clientId);
    const client = await this.prisma.client.findFirst({
      where: {
        id: dto.clientId,
        tenantId: context.tenantId,
        workspaceId: context.workspaceId
      }
    });

    if (!client) {
      throw new NotFoundException("Cliente nao encontrado");
    }

    assertClientOperationalEligibility(client, { action: "email-dry-run" });

    const payloadBase = this.buildTaxPayload({
      consultation,
      client
    });
    const resolvedAttachments = await this.attachmentResolver.resolve({
      consultation,
      client,
      debts: payloadBase.debts,
      includeAttachments: dto.includeAttachments
    });
    const attachmentValidations = resolvedAttachments.validations ?? [];
    const payload: TaxEmailPayload = {
      ...payloadBase,
      attachments: resolvedAttachments.attachments.map((attachment): TaxEmailAttachment => ({
        filename: attachment.fileName,
        path: attachment.filePath,
        contentType: "application/pdf",
        providerCode: consultation.provider.code,
        source: String(attachment.metadata?.source) === "generated-guide" ? "generated-guide" : "existing-guide"
      }))
    };

    const hasNonFinalGuidePdf = attachmentValidations.some(
      (validation) => validation.reason === "NON_FINAL_GUIDE_PDF"
    );

    if (hasNonFinalGuidePdf) {
      throw new BadRequestException("BLOCKED_NON_FINAL_GUIDE_PDF");
    }

    if (this.config.requirePdfAttachment() && consultation.normalizedDebts.length > 0 && payload.attachments.length === 0) {
      throw new BadRequestException("BLOCKED_MISSING_PDF_ATTACHMENT");
    }

    const deliveryPlan = this.attachmentDeliveryService.buildDeliveryPlan({
      dispatchId: `dry-run-simulation:${consultation.id}`,
      tenantId: context.tenantId,
      workspaceId: context.workspaceId,
      clientId: dto.clientId,
      consultationId: consultation.id,
      attachments: resolvedAttachments.attachments.map((attachment, index) => ({
        id: `simulated-attachment-${index + 1}`,
        fileName: attachment.fileName,
        filePath: attachment.filePath,
        mimeType: attachment.mimeType
      }))
    });

    if (deliveryPlan.blockingReason) {
      throw new BadRequestException(deliveryPlan.blockingReason);
    }

    const renderedPayload: TaxEmailPayload = {
      ...payload,
      attachments: payload.attachments.map((attachment, index) => ({
        ...attachment,
        downloadUrl: deliveryPlan.secureLinks[index]?.url,
        downloadExpiresAt: deliveryPlan.secureLinks[index]?.expiresAt
      })),
      attachmentDeliveryMode: deliveryPlan.deliveryMode,
      attachmentDeliveryValidated: deliveryPlan.deliveryValidated
    };

    const rendered = await this.templateService.renderOperationTemplateFromPayload({
      templateKey: dto.templateKey,
      tenantId: context.tenantId,
      workspaceId: context.workspaceId,
      payload: renderedPayload,
      testModeEnabled: this.config.isTestModeEnabled()
    });

    return {
      simulated: true,
      realEmailDispatchCreated: false,
      providerSubmissionAttempted: false,
      providerMessageId: null,
      attachmentCount: payload.attachments.length,
      attachmentPayloadValidated: payload.attachments.length > 0,
      attachmentDeliveryValidated: deliveryPlan.deliveryValidated,
      attachmentsValidation: attachmentValidations,
      deliveryMode: deliveryPlan.deliveryMode,
      secureLinksCount: deliveryPlan.secureLinks.length,
      effectiveRecipient: this.config.isTestModeEnabled()
        ? [this.config.getTestRecipient()].filter((value): value is string => Boolean(value))
        : recipient.toEmails,
      renderedTemplateKey: rendered.templateKey
    };
  }

  private buildTaxPayload(input: {
    consultation: Awaited<ReturnType<PrismaService["consultation"]["findFirst"]>> & {
      provider: { code: string; name: string };
      normalizedDebts: Array<{
        debtType: string;
        debtYear: number | null;
        debtReference: string;
        totalAmount: Prisma.Decimal;
        dueDate: Date | null;
        externalId: string | null;
        metadata: unknown;
      }>;
    };
    client: {
      name: string;
      document: string;
    };
  }): TaxEmailPayload {
    const documentMasked = this.maskDocument(input.client.document);
    const debts = input.consultation.normalizedDebts.map((debt) => {
      const metadata = (debt.metadata as Record<string, unknown> | null) ?? {};
      const identifiers = (metadata.identifiers as Record<string, unknown> | undefined) ?? {};
      const raw = (metadata.raw as Record<string, unknown> | undefined) ?? {};

      return {
        providerCode: input.consultation.provider.code,
        municipalityName: input.consultation.provider.name,
        taxpayerName: input.client.name,
        documentMasked,
        registration: input.consultation.municipalRegistration,
        debtType: debt.debtType,
        year: debt.debtYear ?? undefined,
        reference: debt.debtReference,
        installment: this.normalizeInstallment(metadata.installment ?? raw.parcela),
        dueDate: debt.dueDate ? this.formatDate(debt.dueDate) : undefined,
        amount: Number(debt.totalAmount),
        municipalIdentifier: String(
          metadata.municipalKey
            ?? identifiers.duam
            ?? identifiers.id
            ?? raw.duam
            ?? debt.externalId
            ?? debt.debtReference
        ),
        raw: metadata
      };
    });

    return {
      providerCode: input.consultation.provider.code,
      municipalityName: input.consultation.provider.name,
      taxpayerName: input.client.name,
      documentMasked,
      consultationId: input.consultation.id,
      generatedAt: input.consultation.requestedAt.toISOString(),
      debts,
      totalAmount: debts.reduce((sum, debt) => sum + debt.amount, 0),
      attachments: []
    };
  }

  private maskDocument(value: string) {
    const digits = value.replace(/\D/g, "");
    if (digits.length === 14) {
      return `${digits.slice(0, 2)}.***.***/****-${digits.slice(-2)}`;
    }
    if (digits.length === 11) {
      return `${digits.slice(0, 3)}.***.***-${digits.slice(-2)}`;
    }
    return digits;
  }

  private formatDate(value: Date) {
    return new Intl.DateTimeFormat("pt-BR", {
      timeZone: "America/Sao_Paulo"
    }).format(value);
  }

  private normalizeInstallment(value: unknown) {
    if (typeof value === "string" || typeof value === "number") {
      return value;
    }

    return undefined;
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

  async manualConfirmation(
    id: string,
    dto: ManualEmailDispatchConfirmationDto,
    context: { tenantId: string; workspaceId: string }
  ) {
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

    const currentMetadata = this.asRecord(dispatch.metadata);
    const semanticValidationPassed = currentMetadata.pdfSemanticValidation !== false;
    const recipientEffective = this.asStringArray(currentMetadata.recipientEffective);
    if (!recipientEffective.length) {
      throw new BadRequestException("MANUAL_CONFIRMATION_REQUIRES_EFFECTIVE_RECIPIENT");
    }

    if (dto.pdfCorrect === true && !semanticValidationPassed) {
      throw new BadRequestException("MANUAL_CONFIRMATION_BLOCKED_BY_PDF_SEMANTIC_VALIDATION");
    }

    const confirmedAt = new Date();
    const semanticValidationReason =
      semanticValidationPassed
        ? currentMetadata.pdfSemanticValidationReason ?? null
        : currentMetadata.pdfSemanticValidationReason ?? "NON_FINAL_GUIDE_PDF";
    const rejectedForPdfContent = dto.pdfCorrect !== true;
    const manualConfirmationBlockedReason = rejectedForPdfContent
      ? "PDF anexado corresponde a tela intermediaria ListaDebitos, nao a guia final."
      : null;
    const updated = await this.prisma.emailDispatch.update({
      where: { id: dispatch.id },
      data: {
        metadata: {
          ...currentMetadata,
          inboxConfirmed: dto.inboxConfirmed === true,
          inboxConfirmedAt: confirmedAt.toISOString(),
          inboxConfirmedBy: dto.confirmedBy,
          attachmentInboxConfirmed: dto.attachmentInboxConfirmed === true,
          attachmentInboxConfirmedAt: confirmedAt.toISOString(),
          attachmentInboxConfirmedBy: dto.confirmedBy,
          pdfOpened: dto.pdfOpened === true,
          pdfCorrect: dto.pdfCorrect === true,
          pdfSemanticValidation: rejectedForPdfContent ? false : semanticValidationPassed,
          pdfSemanticValidationReason:
            rejectedForPdfContent
              ? "NON_FINAL_GUIDE_PDF_LISTA_DEBITOS"
              : semanticValidationReason,
          deliveryConfirmed: dto.inboxConfirmed === true && dto.attachmentInboxConfirmed === true,
          operationalDeliveryReady:
            dto.inboxConfirmed === true
            && dto.attachmentInboxConfirmed === true
            && dto.pdfOpened === true
            && dto.pdfCorrect === true,
          deliveryReadinessReason:
            dto.inboxConfirmed === true
            && dto.attachmentInboxConfirmed === true
            && dto.pdfOpened === true
            && dto.pdfCorrect === true
              ? "INBOX_AND_ATTACHMENT_CONFIRMED"
              : rejectedForPdfContent
                ? "PDF_CONTENT_VALIDATION_FAILED"
                : "MANUAL_CONFIRMATION_INCOMPLETE",
          manualConfirmationBlocked: rejectedForPdfContent,
          manualConfirmationBlockedReason,
          manualConfirmationNotes: dto.notes?.trim() || null
        } as Prisma.InputJsonValue
      }
    });

    await this.emailEventService.createMany(
      dispatch.id,
      process.env.SERVICE_NAME_API ?? "fiscal-gateway-api",
      [
        {
          eventType: rejectedForPdfContent ? "FAILED" : "MANUAL_INBOX_CONFIRMED",
          providerMessageId: dispatch.providerMessageId ?? null,
          payload: {
            manualConfirmationOutcome: rejectedForPdfContent ? "REJECTED" : "CONFIRMED",
            inboxConfirmed: dto.inboxConfirmed,
            attachmentInboxConfirmed: dto.attachmentInboxConfirmed,
            pdfOpened: dto.pdfOpened,
            pdfCorrect: dto.pdfCorrect,
            pdfSemanticValidation: rejectedForPdfContent ? false : semanticValidationPassed,
            pdfSemanticValidationReason:
              rejectedForPdfContent
                ? "NON_FINAL_GUIDE_PDF_LISTA_DEBITOS"
                : semanticValidationReason,
            manualConfirmationBlocked: rejectedForPdfContent,
            manualConfirmationBlockedReason,
            confirmedBy: dto.confirmedBy,
            notes: dto.notes?.trim() || null,
            recipientEffective: recipientEffective.map((value) => this.maskEmail(value)),
            confirmedAt: confirmedAt.toISOString()
          }
        }
      ]
    );

    return this.getHistoryById(updated.id, context);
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

  private asRecord(value: unknown) {
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  }

  private asStringArray(value: unknown) {
    return Array.isArray(value) ? value.map((entry) => String(entry)) : [];
  }

  private maskEmail(value: string) {
    const [localPart, domain] = value.split("@");
    if (!localPart || !domain) {
      return "***";
    }

    const visible = localPart.slice(0, Math.min(2, localPart.length));
    return `${visible}${"*".repeat(Math.max(localPart.length - visible.length, 2))}@${domain}`;
  }
}
