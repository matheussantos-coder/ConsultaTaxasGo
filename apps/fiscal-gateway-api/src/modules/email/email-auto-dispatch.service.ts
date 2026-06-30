import { Injectable, NotFoundException } from "@nestjs/common";
import {
  CLIENT_PROVIDER_ACCOUNT_STATUSES,
  CLIENT_STATUSES,
  CONSULTATION_STATUSES,
  EMAIL_CHANNELS,
  EMAIL_DISPATCH_STATUSES
} from "@fiscal/shared";
import { PrismaService } from "../prisma/prisma.service";
import { EmailDispatchService } from "./email-dispatch.service";
import { EmailDispatchSenderService } from "./email-dispatch-sender.service";
import { EmailDispatchStatusService } from "./email-dispatch-status.service";
import { EmailEventService } from "./email-event.service";
import { EmailAutoDispatchConfigService } from "./email-auto-dispatch-config.service";

type AutoDispatchReason =
  | "AUTO_DISPATCH_DISABLED"
  | "PROVIDER_OUT_OF_SCOPE"
  | "CONSULTATION_NOT_SUCCESS"
  | "CONSULTATION_WITHOUT_DEBTS"
  | "CLIENT_PROVIDER_ACCOUNT_NOT_FOUND"
  | "CLIENT_INACTIVE"
  | "CLIENT_TEST_BLOCKED"
  | "CLIENT_PROCESSING_BLOCKED"
  | "CLIENT_CONTACT_NOT_FOUND"
  | "AUTO_DISPATCH_SKIPPED_DUPLICATE"
  | "BLOCKED_NON_FINAL_GUIDE_PDF"
  | "BLOCKED_MISSING_PDF_ATTACHMENT"
  | "BLOCKED_ATTACHMENT_DELIVERY_UNAVAILABLE";

@Injectable()
export class EmailAutoDispatchService {
  private readonly prisma: PrismaService;
  private readonly emailDispatchService: EmailDispatchService;
  private readonly emailDispatchSenderService: EmailDispatchSenderService;
  private readonly emailDispatchStatusService: Pick<EmailDispatchStatusService, "pollStatus">;
  private readonly emailEventService: EmailEventService;
  private readonly config: EmailAutoDispatchConfigService;

  constructor(
    prisma: PrismaService,
    emailDispatchService: EmailDispatchService,
    emailDispatchSenderService: EmailDispatchSenderService,
    emailDispatchStatusService: EmailDispatchStatusService,
    emailEventService: EmailEventService,
    config: EmailAutoDispatchConfigService
  ) {
    this.prisma = prisma;
    this.emailDispatchService = emailDispatchService;
    this.emailDispatchSenderService = emailDispatchSenderService;
    this.emailDispatchStatusService = emailDispatchStatusService;
    this.emailEventService = emailEventService;
    this.config = config;
  }

  async handleConsultationCompleted(input: {
    consultationId: string;
    tenantId: string;
    workspaceId: string;
    correlationId: string;
    options?: {
      requireAutomationEnabled?: boolean;
      sendEnabledOverride?: boolean;
      simulateOnly?: boolean;
      trigger?: string;
    };
  }) {
    const consultation = await this.prisma.consultation.findFirst({
      where: {
        id: input.consultationId,
        tenantId: input.tenantId,
        workspaceId: input.workspaceId
      },
      include: {
        provider: {
          select: {
            id: true,
            code: true,
            name: true
          }
        },
        normalizedDebts: {
          orderBy: {
            createdAt: "asc"
          }
        }
      }
    });

    if (!consultation) {
      throw new NotFoundException("Consulta nao encontrada");
    }

    const requireAutomationEnabled = input.options?.requireAutomationEnabled ?? true;
    if (requireAutomationEnabled && !this.config.isEnabled()) {
      return this.buildSkipped({
        consultation,
        reason: "AUTO_DISPATCH_DISABLED",
        configSnapshot: this.config.snapshot()
      });
    }

    if (!this.config.isProviderAllowed(consultation.provider.code)) {
      return this.buildSkipped({
        consultation,
        reason: "PROVIDER_OUT_OF_SCOPE",
        configSnapshot: this.config.snapshot()
      });
    }

    if (
      consultation.status !== CONSULTATION_STATUSES.SUCCESS &&
      consultation.status !== CONSULTATION_STATUSES.PARTIAL_SUCCESS
    ) {
      return this.buildSkipped({
        consultation,
        reason: "CONSULTATION_NOT_SUCCESS",
        configSnapshot: this.config.snapshot()
      });
    }

    if (this.config.shouldSendOnlyWhenDebts() && !consultation.normalizedDebts.length) {
      return this.buildSkipped({
        consultation,
        reason: "CONSULTATION_WITHOUT_DEBTS",
        configSnapshot: this.config.snapshot()
      });
    }

    const providerAccount =
      await this.prisma.clientProviderAccount.findFirst({
      where: {
        tenantId: input.tenantId,
        workspaceId: input.workspaceId,
        providerId: consultation.providerId,
        municipalRegistration: consultation.municipalRegistration,
        status: CLIENT_PROVIDER_ACCOUNT_STATUSES.ACTIVE
      },
      include: {
        client: {
          include: {
            contacts: {
              where: {
                isActive: true
              },
              orderBy: [{ isPrimary: "desc" }, { isBilling: "desc" }, { createdAt: "asc" }]
            }
          }
        }
      }
    })
      ?? await this.findProviderAccountByNormalizedRegistration({
        tenantId: input.tenantId,
        workspaceId: input.workspaceId,
        providerId: consultation.providerId,
        municipalRegistration: consultation.municipalRegistration
      });

    if (!providerAccount) {
      return this.buildSkipped({
        consultation,
        reason: "CLIENT_PROVIDER_ACCOUNT_NOT_FOUND",
        configSnapshot: this.config.snapshot()
      });
    }

    if (providerAccount.client.status !== CLIENT_STATUSES.ACTIVE) {
      return this.buildSkipped({
        consultation,
        clientId: providerAccount.clientId,
        reason: "CLIENT_INACTIVE",
        configSnapshot: this.config.snapshot()
      });
    }

    if (providerAccount.client.processingBlocked) {
      return this.buildSkipped({
        consultation,
        clientId: providerAccount.clientId,
        reason: "CLIENT_PROCESSING_BLOCKED",
        configSnapshot: this.config.snapshot()
      });
    }

    if (
      providerAccount.client.isTest &&
      (process.env.ALLOW_TEST_CLIENT_PROCESSING ?? "false").trim().toLowerCase() !== "true"
    ) {
      return this.buildSkipped({
        consultation,
        clientId: providerAccount.clientId,
        reason: "CLIENT_TEST_BLOCKED",
        configSnapshot: this.config.snapshot()
      });
    }

    const primaryContact =
      providerAccount.client.contacts.find((contact) => contact.isPrimary) ??
      providerAccount.client.contacts.find((contact) => contact.isBilling) ??
      providerAccount.client.contacts[0];

    if (!primaryContact) {
      return this.buildSkipped({
        consultation,
        clientId: providerAccount.clientId,
        reason: "CLIENT_CONTACT_NOT_FOUND",
        configSnapshot: this.config.snapshot()
      });
    }

    const templateKey = this.config.resolveTemplateKey();
    const duplicate = await this.prisma.emailDispatch.findFirst({
      where: {
        tenantId: input.tenantId,
        workspaceId: input.workspaceId,
        consultationId: consultation.id,
        clientId: providerAccount.clientId,
        templateKey,
        channel: EMAIL_CHANNELS.EMAIL,
        status: {
          in: [
            EMAIL_DISPATCH_STATUSES.DRY_RUN,
            EMAIL_DISPATCH_STATUSES.READY,
            EMAIL_DISPATCH_STATUSES.SENDING,
            EMAIL_DISPATCH_STATUSES.ACCEPTED,
            EMAIL_DISPATCH_STATUSES.DELIVERED,
            EMAIL_DISPATCH_STATUSES.OPENED
          ]
        }
      },
      include: {
        events: {
          orderBy: {
            eventAt: "asc"
          }
        }
      },
      orderBy: {
        createdAt: "desc"
      }
    });

    if (duplicate) {
      const duplicateDispatchHasProviderMessageId = typeof duplicate.providerMessageId === "string" && duplicate.providerMessageId.trim().length > 0;
      const duplicateDispatchSent = duplicate.dispatchedAt instanceof Date || duplicate.status === EMAIL_DISPATCH_STATUSES.ACCEPTED || duplicate.status === EMAIL_DISPATCH_STATUSES.DELIVERED || duplicate.status === EMAIL_DISPATCH_STATUSES.OPENED;
      const duplicateEvents = await this.emailEventService.createMany(
        duplicate.id,
        process.env.SERVICE_NAME_API ?? "fiscal-gateway-api",
        [
          {
            eventType: "DRY_RUN_CREATED",
            payload: {
              autoDispatchLifecycle: "AUTO_DISPATCH_SKIPPED",
              reason: "duplicate",
              consultationId: consultation.id,
              templateKey
            }
          }
        ]
      );

      const polledStatus =
        duplicateDispatchHasProviderMessageId && duplicateDispatchSent
          ? await this.emailDispatchStatusService
              .pollStatus({
                dispatchId: duplicate.id,
                tenantId: input.tenantId,
                workspaceId: input.workspaceId
              })
              .catch(() => null)
          : null;

      return {
        created: false,
        sent: duplicateDispatchSent,
        skipped: true,
        reason: "AUTO_DISPATCH_SKIPPED_DUPLICATE" as const,
        dispatch: polledStatus?.dispatch ?? {
          id: duplicate.id,
          consultationId: duplicate.consultationId,
          clientId: duplicate.clientId,
          status: duplicate.status,
          templateKey: duplicate.templateKey,
          providerMessageId: duplicate.providerMessageId,
          providerHttpStatus: duplicate.providerHttpStatus
        },
        events: [
          ...duplicateEvents.map((event) => this.mapEvent(event)),
          ...(polledStatus?.events ?? [])
        ],
        effectiveRecipient: this.resolveEffectiveRecipient(primaryContact.email),
        config: this.config.snapshot(),
        consultation: this.mapConsultation(consultation),
        client: this.mapClient(providerAccount.client),
        contact: this.mapContact(primaryContact),
        debtsCount: consultation.normalizedDebts.length
      };
    }

    if (input.options?.simulateOnly) {
      const simulated = await this.emailDispatchService.simulateDryRun(
        {
          clientId: providerAccount.clientId,
          consultationId: consultation.id,
          templateKey,
          includeAttachments: this.config.shouldAttachGuides()
        },
        {
          tenantId: input.tenantId,
          workspaceId: input.workspaceId,
          correlationId: input.correlationId
        }
      );

      return {
        created: false,
        sent: false,
        skipped: false,
        reason: "SIMULATED_EMAIL_DISPATCH" as const,
        dispatch: null,
        events: [],
        simulation: simulated,
        effectiveRecipient: this.resolveEffectiveRecipient(primaryContact.email),
        config: this.config.snapshot(),
        consultation: this.mapConsultation(consultation),
        client: this.mapClient(providerAccount.client),
        contact: this.mapContact(primaryContact),
        debtsCount: consultation.normalizedDebts.length
      };
    }

    let created;
    try {
      created = await this.emailDispatchService.createDryRun(
        {
          clientId: providerAccount.clientId,
          consultationId: consultation.id,
          templateKey,
          includeAttachments: this.config.shouldAttachGuides()
        },
        {
          tenantId: input.tenantId,
          workspaceId: input.workspaceId,
          correlationId: input.correlationId
        }
      );
    } catch (error) {
      if (error instanceof Error && error.message.includes("BLOCKED_NON_FINAL_GUIDE_PDF")) {
        return this.buildSkipped({
          consultation,
          clientId: providerAccount.clientId,
          reason: "BLOCKED_NON_FINAL_GUIDE_PDF",
          configSnapshot: this.config.snapshot()
        });
      }

      if (error instanceof Error && error.message.includes("BLOCKED_MISSING_PDF_ATTACHMENT")) {
        return this.buildSkipped({
          consultation,
          clientId: providerAccount.clientId,
          reason: "BLOCKED_MISSING_PDF_ATTACHMENT",
          configSnapshot: this.config.snapshot()
        });
      }

      if (error instanceof Error && error.message.includes("BLOCKED_ATTACHMENT_DELIVERY_UNAVAILABLE")) {
        return this.buildSkipped({
          consultation,
          clientId: providerAccount.clientId,
          reason: "BLOCKED_ATTACHMENT_DELIVERY_UNAVAILABLE",
          configSnapshot: this.config.snapshot()
        });
      }

      throw error;
    }

    const autoCreatedEvents = await this.emailEventService.createMany(
      created.dispatch.id,
      process.env.SERVICE_NAME_API ?? "fiscal-gateway-api",
      [
        {
          eventType: "DISPATCH_CREATED",
          payload: {
            autoDispatchLifecycle: "AUTO_DISPATCH_CREATED",
            consultationId: consultation.id,
            templateKey,
            sendEnabled: input.options?.sendEnabledOverride ?? this.config.isSendEnabled(),
            testModeEnabled: this.config.isTestModeEnabled()
          }
        }
      ]
    );

    const sendEnabled = input.options?.sendEnabledOverride ?? this.config.isSendEnabled();
    if (!sendEnabled) {
      return {
        created: true,
        sent: false,
        skipped: false,
        reason: null,
        dispatch: created.dispatch,
        events: [...created.events, ...autoCreatedEvents.map((event) => this.mapEvent(event))],
        effectiveRecipient: this.resolveEffectiveRecipient(primaryContact.email),
        config: this.config.snapshot(),
        consultation: this.mapConsultation(consultation),
        client: this.mapClient(providerAccount.client),
        contact: this.mapContact(primaryContact),
        debtsCount: consultation.normalizedDebts.length
      };
    }

    const sent = await this.emailDispatchSenderService.send({
      dispatchId: created.dispatch.id,
      tenantId: input.tenantId,
      workspaceId: input.workspaceId
    });

    return {
      created: true,
      sent: true,
      skipped: false,
      reason: null,
      dispatch: sent.dispatch,
      events: [...created.events, ...autoCreatedEvents.map((event) => this.mapEvent(event)), ...sent.events],
      effectiveRecipient: sent.effectiveRecipients,
      config: this.config.snapshot(),
      consultation: this.mapConsultation(consultation),
      client: this.mapClient(providerAccount.client),
      contact: this.mapContact(primaryContact),
      debtsCount: consultation.normalizedDebts.length
    };
  }

  private buildSkipped(input: {
    consultation: {
      id: string;
      status: string;
      providerId: string;
      municipalRegistration: string;
      correlationId: string;
      provider: { code: string; name: string; id: string };
      normalizedDebts: Array<unknown>;
    };
    reason: AutoDispatchReason;
    configSnapshot: ReturnType<EmailAutoDispatchConfigService["snapshot"]>;
    clientId?: string;
  }) {
    return {
      created: false,
      sent: false,
      skipped: true,
      reason: input.reason,
      dispatch: null,
      events: [],
      effectiveRecipient: input.configSnapshot.testModeEnabled ? [input.configSnapshot.testRecipient].filter(Boolean) : [],
      config: input.configSnapshot,
      consultation: this.mapConsultation(input.consultation),
      client: input.clientId ? { id: input.clientId } : null,
      contact: null,
      debtsCount: input.consultation.normalizedDebts.length
    };
  }

  private resolveEffectiveRecipient(realRecipient: string) {
    if (this.config.isTestModeEnabled()) {
      return [this.config.getTestRecipient()].filter((value): value is string => Boolean(value));
    }

    return [realRecipient];
  }

  private mapConsultation(consultation: {
    id: string;
    status: string;
    providerId: string;
    municipalRegistration: string;
    correlationId: string;
    provider: { code: string; name: string; id: string };
  }) {
    return {
      id: consultation.id,
      status: consultation.status,
      providerId: consultation.providerId,
      providerCode: consultation.provider.code,
      providerName: consultation.provider.name,
      municipalRegistration: consultation.municipalRegistration,
      correlationId: consultation.correlationId
    };
  }

  private mapClient(client: { id: string; name?: string; document?: string }) {
    return {
      id: client.id,
      name: client.name ?? null,
      document: client.document ?? null
    };
  }

  private mapContact(contact: { id: string; email: string; name: string | null; role: string }) {
    return {
      id: contact.id,
      email: contact.email,
      name: contact.name,
      role: contact.role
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
      eventType: event.eventType,
      eventAt: event.eventAt.toISOString(),
      source: event.source,
      payload: (event.payload as Record<string, unknown> | null) ?? null,
      createdAt: event.createdAt.toISOString()
    };
  }

  private async findProviderAccountByNormalizedRegistration(input: {
    tenantId: string;
    workspaceId: string;
    providerId: string;
    municipalRegistration: string;
  }) {
    const accounts = await this.prisma.clientProviderAccount.findMany({
      where: {
        tenantId: input.tenantId,
        workspaceId: input.workspaceId,
        providerId: input.providerId,
        status: CLIENT_PROVIDER_ACCOUNT_STATUSES.ACTIVE
      },
      include: {
        client: {
          include: {
            contacts: {
              where: {
                isActive: true
              },
              orderBy: [{ isPrimary: "desc" }, { isBilling: "desc" }, { createdAt: "asc" }]
            }
          }
        }
      }
    });

    const normalizedTarget = this.normalizeMunicipalRegistration(input.municipalRegistration);
    return accounts.find((account) =>
      this.normalizeMunicipalRegistration(account.municipalRegistration) === normalizedTarget
    ) ?? null;
  }

  private normalizeMunicipalRegistration(value: string) {
    const digits = String(value ?? "").replace(/\D/g, "");
    return digits || String(value ?? "").trim().toLowerCase();
  }
}
