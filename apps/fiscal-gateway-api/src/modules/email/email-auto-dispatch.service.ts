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
import { EmailEventService } from "./email-event.service";
import { EmailAutoDispatchConfigService } from "./email-auto-dispatch-config.service";

type AutoDispatchReason =
  | "AUTO_DISPATCH_DISABLED"
  | "CONSULTATION_NOT_SUCCESS"
  | "CONSULTATION_WITHOUT_DEBTS"
  | "CLIENT_PROVIDER_ACCOUNT_NOT_FOUND"
  | "CLIENT_INACTIVE"
  | "CLIENT_CONTACT_NOT_FOUND"
  | "AUTO_DISPATCH_SKIPPED_DUPLICATE";

@Injectable()
export class EmailAutoDispatchService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly emailDispatchService: EmailDispatchService,
    private readonly emailDispatchSenderService: EmailDispatchSenderService,
    private readonly emailEventService: EmailEventService,
    private readonly config: EmailAutoDispatchConfigService
  ) {}

  async handleConsultationCompleted(input: {
    consultationId: string;
    tenantId: string;
    workspaceId: string;
    correlationId: string;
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

    if (!this.config.isEnabled()) {
      return this.buildSkipped({
        consultation,
        reason: "AUTO_DISPATCH_DISABLED",
        configSnapshot: this.config.snapshot()
      });
    }

    if (consultation.status !== CONSULTATION_STATUSES.SUCCESS) {
      return this.buildSkipped({
        consultation,
        reason: "CONSULTATION_NOT_SUCCESS",
        configSnapshot: this.config.snapshot()
      });
    }

    if (!consultation.normalizedDebts.length) {
      return this.buildSkipped({
        consultation,
        reason: "CONSULTATION_WITHOUT_DEBTS",
        configSnapshot: this.config.snapshot()
      });
    }

    const providerAccount = await this.prisma.clientProviderAccount.findFirst({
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

      return {
        created: false,
        sent: false,
        skipped: true,
        reason: "AUTO_DISPATCH_SKIPPED_DUPLICATE" as const,
        dispatch: {
          id: duplicate.id,
          consultationId: duplicate.consultationId,
          clientId: duplicate.clientId,
          status: duplicate.status,
          templateKey: duplicate.templateKey,
          providerMessageId: duplicate.providerMessageId,
          providerHttpStatus: duplicate.providerHttpStatus
        },
        events: duplicateEvents.map((event) => this.mapEvent(event)),
        effectiveRecipient: this.resolveEffectiveRecipient(primaryContact.email),
        config: this.config.snapshot(),
        consultation: this.mapConsultation(consultation),
        client: this.mapClient(providerAccount.client),
        contact: this.mapContact(primaryContact),
        debtsCount: consultation.normalizedDebts.length
      };
    }

    const created = await this.emailDispatchService.createDryRun(
      {
        clientId: providerAccount.clientId,
        consultationId: consultation.id,
        templateKey,
        includeAttachments: false
      },
      {
        tenantId: input.tenantId,
        workspaceId: input.workspaceId,
        correlationId: input.correlationId
      }
    );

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
            sendEnabled: this.config.isSendEnabled(),
            testModeEnabled: this.config.isTestModeEnabled()
          }
        }
      ]
    );

    if (!this.config.isSendEnabled()) {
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
}
