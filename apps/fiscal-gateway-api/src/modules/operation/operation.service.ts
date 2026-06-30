import { randomUUID } from "crypto";
import { promises as fs } from "fs";
import path from "path";
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException
} from "@nestjs/common";
import {
  ClientContactRole,
  ClientDocumentType,
  ClientProviderAccountStatus,
  ClientStatus,
  ConsultationStatus,
  Prisma
} from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { ConsultationExecutionService } from "../../services/execution/consultation-execution.service";
import { CreateOperationClientDto, OperationClientContactDto, OperationClientProviderAccountDto } from "../../domains/operation/dto/create-operation-client.dto";
import { UpdateOperationClientDto } from "../../domains/operation/dto/update-operation-client.dto";
import { UpdateOperationContactDto } from "../../domains/operation/dto/update-operation-contact.dto";
import { UpdateOperationProviderAccountDto } from "../../domains/operation/dto/update-operation-provider-account.dto";
import { RunOperationConsultationDto } from "../../domains/operation/dto/run-consultation.dto";
import { isValidDocument, maskDocument, normalizeDocument } from "../clients/client-validation.util";
import {
  assertClientOperationalEligibility,
  isClientMarkedAsTest,
  normalizeEmail,
  normalizePhone,
  normalizeText,
  readClientTestSignals
} from "../clients/client-operational-policy.util";
import {
  classifyOperationalOutcome,
  deriveReviewReason,
  needsManualReview
} from "./operation-batch-outcome";

type RequestContext = { tenantId: string; workspaceId: string };
type BatchClientFilters = {
  outcome?: string;
  provider?: string;
  status?: string;
  search?: string;
  page?: string;
  pageSize?: string;
};

@Injectable()
export class OperationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly consultationExecutionService: ConsultationExecutionService
  ) {}

  async getDashboard(context: RequestContext) {
    const today = this.startOfDay();
    const dailyResults = await this.listDailyResults(context);
    const latestDailyResult = dailyResults[0] ?? null;
    const [clients, providers, executionsToday, debtsToday, emailsToday, failuresToday, latest, scheduler] =
      await Promise.all([
        this.prisma.client.count({
          where: {
            tenantId: context.tenantId,
            workspaceId: context.workspaceId,
            status: ClientStatus.ACTIVE,
            processingBlocked: false,
            isTest: false
          }
        }),
        this.prisma.provider.count({ where: { status: "ACTIVE" } }),
        this.prisma.consultation.count({
          where: { tenantId: context.tenantId, workspaceId: context.workspaceId, createdAt: { gte: today } }
        }),
        this.prisma.consultation.count({
          where: {
            tenantId: context.tenantId,
            workspaceId: context.workspaceId,
            createdAt: { gte: today },
            normalizedDebts: { some: {} }
          }
        }),
        this.prisma.emailDispatch.count({
          where: { tenantId: context.tenantId, workspaceId: context.workspaceId, createdAt: { gte: today } }
        }),
        this.prisma.consultation.count({
          where: {
            tenantId: context.tenantId,
            workspaceId: context.workspaceId,
            createdAt: { gte: today },
            status: { in: [ConsultationStatus.FAILED, ConsultationStatus.TIMEOUT, ConsultationStatus.BLOCKED] }
          }
        }),
        this.prisma.consultation.findFirst({
          where: { tenantId: context.tenantId, workspaceId: context.workspaceId },
          include: { provider: true, normalizedDebts: true, emailDispatches: true },
          orderBy: { createdAt: "desc" }
        }),
        this.getSchedulerSnapshot()
      ]);

    return {
      cards: {
        clientsActive: clients,
        providersActive: providers,
        executionsToday,
        consultationsWithDebts: debtsToday,
        emailsSent: emailsToday,
        failuresToday,
        lastExecutionAt: latest?.createdAt?.toISOString() ?? null,
        nextExecutionAt: scheduler.nextExecutionAt,
        schedulerStatus: scheduler.status,
        queueName: scheduler.queueName,
        waitingJobs: scheduler.waitingJobs,
        failedJobs: scheduler.failedJobs,
        completedJobs: scheduler.completedJobs,
        emailWaitingJobs: scheduler.emailWaitingJobs,
        emailFailedJobs: scheduler.emailFailedJobs,
        emailCompletedJobs: scheduler.emailCompletedJobs,
        redisVersion: scheduler.redisVersion,
        emailsQueued: latestDailyResult?.totalEmailsQueued ?? 0,
        emailsFailed: latestDailyResult?.totalEmailsFailed ?? 0,
        emailsSkipped: latestDailyResult?.totalEmailsSkipped ?? 0,
        attachmentsSent: latestDailyResult?.totalPdfsAttached ?? 0,
        operationSummaryEmailSent: latestDailyResult?.operationSummaryEmailSent ?? false,
        operationSummaryProviderMessageId: latestDailyResult?.operationSummaryProviderMessageId ?? null,
        latestDailyRunId: latestDailyResult?.dailyRunId ?? null,
        latestDailyStatus: latestDailyResult?.status ?? null,
        latestDailyReportPath: latestDailyResult?.markdownReportPath ?? latestDailyResult?.dailyReportPath ?? null,
        cityInProgress: scheduler.cityInProgress ?? latestDailyResult?.cityInProgress ?? null,
        cityOrder: scheduler.cityOrder ?? latestDailyResult?.cityOrder ?? [],
        aparecidaStatus: latestDailyResult?.aparecidaStatus ?? null,
        goianiaStatus: latestDailyResult?.goianiaStatus ?? null,
        totalConsulted: latestDailyResult?.totalConsulted ?? 0
      },
      mode: {
        emailTestMode: this.readBoolean("EMAIL_TEST_MODE", true),
        allowRealRecipients: this.readBoolean("EMAIL_ALLOW_REAL_RECIPIENTS", false),
        dailyBatchDryRun: this.readBoolean("DAILY_BATCH_DRY_RUN", true)
      },
      recentExecutions: await this.listExecutions({}, context, 10),
      recentAlerts: await this.listAlerts(context, 10)
    };
  }

  async listClients(context: RequestContext) {
    const clients = await this.prisma.client.findMany({
      where: { tenantId: context.tenantId, workspaceId: context.workspaceId },
      include: {
        contacts: { orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }] },
        providerAccounts: { include: { provider: true }, orderBy: { createdAt: "desc" } },
        emailDispatches: { orderBy: { createdAt: "desc" }, take: 1 }
      },
      orderBy: { createdAt: "desc" }
    });

    return Promise.all(clients.map(async (client) => {
      const latestConsultation = await this.prisma.consultation.findFirst({
        where: {
          tenantId: context.tenantId,
          workspaceId: context.workspaceId,
          municipalRegistration: { in: client.providerAccounts.map((item) => item.municipalRegistration) }
        },
        include: { provider: true },
        orderBy: { createdAt: "desc" }
      });

      return {
        id: client.id,
        name: client.name,
        document: client.document,
        documentType: client.documentType,
        status: client.status,
        source: client.source,
        importSource: client.importSource,
        isTest: client.isTest,
        processingBlocked: client.processingBlocked,
        processingBlockedReason: client.processingBlockedReason,
        testSignals: readClientTestSignals({
          name: client.name,
          source: client.source,
          importSource: client.importSource,
          metadata: client.metadata,
          contacts: client.contacts.map((item) => ({ email: item.email }))
        }),
        phone: this.readClientMetadata(client.metadata).phone,
        receivesTaxEmails: this.readClientMetadata(client.metadata).receivesTaxEmails,
        contactsActive: client.contacts.filter((item) => item.isActive).length,
        contacts: client.contacts.map((item) => this.mapContact(item)),
        providerAccounts: client.providerAccounts.map((item) => this.mapProviderAccount(item)),
        lastConsultationAt: latestConsultation?.createdAt?.toISOString() ?? null,
        lastStatus: latestConsultation?.status ?? null
      };
    }));
  }

  async getClient(id: string, context: RequestContext) {
    const client = await this.prisma.client.findFirst({
      where: { id, tenantId: context.tenantId, workspaceId: context.workspaceId },
      include: {
        contacts: { orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }] },
        providerAccounts: { include: { provider: true }, orderBy: { createdAt: "desc" } }
      }
    });

    if (!client) {
      throw new NotFoundException("Cliente nao encontrado");
    }

    return {
      id: client.id,
      name: client.name,
      document: client.document,
      documentType: client.documentType,
      status: client.status,
      source: client.source,
      importSource: client.importSource,
      isTest: client.isTest,
      processingBlocked: client.processingBlocked,
      processingBlockedReason: client.processingBlockedReason,
      metadata: this.readClientMetadata(client.metadata),
      contacts: client.contacts.map((item) => this.mapContact(item)),
      providerAccounts: client.providerAccounts.map((item) => this.mapProviderAccount(item))
    };
  }

  async createClient(dto: CreateOperationClientDto, context: RequestContext) {
    const document = normalizeDocument(dto.document);
    if (!isValidDocument(document, dto.documentType as "CPF" | "CNPJ")) {
      throw new BadRequestException("Documento invalido");
    }

    this.ensureReceivingContact(dto.contacts);
    const providersByCode = await this.resolveProviders(dto.providerAccounts ?? []);

    try {
      return await this.prisma.$transaction(async (tx) => {
        const client = await tx.client.create({
          data: {
            tenantId: context.tenantId,
            workspaceId: context.workspaceId,
            name: dto.name.trim(),
            document,
            documentType: dto.documentType as ClientDocumentType,
            status: dto.active === false ? ClientStatus.INACTIVE : ClientStatus.ACTIVE,
            source: dto.source?.trim() || "manual",
            importSource: dto.importSource?.trim() || null,
            isTest: dto.isTest === true,
            processingBlocked: dto.processingBlocked === true,
            processingBlockedReason: dto.processingBlockedReason?.trim() || null,
            metadata: {
              phone: dto.phone?.trim() || null,
              receivesTaxEmails: dto.receivesTaxEmails !== false,
              primaryEmail: dto.email.trim().toLowerCase()
            } as Prisma.InputJsonValue
          }
        });

        for (const [index, contact] of dto.contacts.entries()) {
          await tx.clientContact.create({
            data: {
              clientId: client.id,
              email: contact.email.trim().toLowerCase(),
              name: contact.name?.trim() || null,
              role: (contact.role as ClientContactRole) ?? ClientContactRole.FINANCE,
              isPrimary: contact.isPrimary ?? index === 0,
              isBilling: (contact.receivesTaxEmails ?? true) || contact.role === "FINANCE",
              isActive: contact.isActive !== false,
              metadata: {
                receivesTaxEmails: contact.receivesTaxEmails !== false
              } as Prisma.InputJsonValue
            }
          });
        }

        for (const account of dto.providerAccounts ?? []) {
          const provider = providersByCode.get(account.providerCode.toLowerCase());
          if (!provider) {
            continue;
          }

          await tx.clientProviderAccount.create({
            data: {
              tenantId: context.tenantId,
              workspaceId: context.workspaceId,
              clientId: client.id,
              providerId: provider.id,
              municipalRegistration: account.providerIdentifier.trim(),
              status: account.active === false ? ClientProviderAccountStatus.INACTIVE : ClientProviderAccountStatus.ACTIVE,
              metadata: {
                identifierType: account.identifierType,
                providerCode: provider.code,
                providerIdentifier: account.providerIdentifier.trim(),
                ...(account.metadata ?? {})
              } as Prisma.InputJsonValue
            }
          });
        }

        const createdClient = await tx.client.findFirst({
          where: { id: client.id, tenantId: context.tenantId, workspaceId: context.workspaceId },
          include: {
            contacts: { orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }] },
            providerAccounts: { include: { provider: true }, orderBy: { createdAt: "desc" } }
          }
        });

        if (!createdClient) {
          throw new NotFoundException("Cliente nao encontrado");
        }

        return {
          id: createdClient.id,
          name: createdClient.name,
          document: createdClient.document,
          documentType: createdClient.documentType,
          status: createdClient.status,
          source: createdClient.source,
          importSource: createdClient.importSource,
          isTest: createdClient.isTest,
          processingBlocked: createdClient.processingBlocked,
          processingBlockedReason: createdClient.processingBlockedReason,
          metadata: this.readClientMetadata(createdClient.metadata),
          contacts: createdClient.contacts.map((item) => this.mapContact(item)),
          providerAccounts: createdClient.providerAccounts.map((item) => this.mapProviderAccount(item))
        };
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new ConflictException("Ja existe cliente com este documento");
      }
      throw error;
    }
  }

  async updateClient(id: string, dto: UpdateOperationClientDto, context: RequestContext) {
    const existing = await this.ensureClient(id, context);
    const metadata = this.readClientMetadata(existing.metadata);
    await this.prisma.client.update({
      where: { id: existing.id },
      data: {
        name: dto.name?.trim() || existing.name,
        status: dto.active === false ? ClientStatus.INACTIVE : dto.active === true ? ClientStatus.ACTIVE : existing.status,
        source: dto.source?.trim() ?? existing.source ?? null,
        importSource: dto.importSource?.trim() ?? existing.importSource ?? null,
        isTest: dto.isTest ?? existing.isTest,
        processingBlocked: dto.processingBlocked ?? existing.processingBlocked,
        processingBlockedReason:
          dto.processingBlockedReason !== undefined
            ? dto.processingBlockedReason?.trim() || null
            : existing.processingBlockedReason,
        metadata: {
          ...metadata,
          phone: dto.phone?.trim() ?? metadata.phone ?? null,
          receivesTaxEmails: dto.receivesTaxEmails ?? metadata.receivesTaxEmails ?? true,
          primaryEmail: dto.email?.trim().toLowerCase() ?? metadata.primaryEmail ?? null
        } as Prisma.InputJsonValue
      }
    });

    return this.getClient(id, context);
  }

  async deactivateClient(id: string, context: RequestContext) {
    await this.ensureClient(id, context);
    await this.prisma.client.update({
      where: { id },
      data: { status: ClientStatus.INACTIVE }
    });

    return { id, deleted: true };
  }

  async addContact(clientId: string, dto: OperationClientContactDto, context: RequestContext) {
    await this.ensureClient(clientId, context);
    return this.prisma.clientContact.create({
      data: {
        clientId,
        email: dto.email.trim().toLowerCase(),
        name: dto.name?.trim() || null,
        role: dto.role as ClientContactRole,
        isPrimary: dto.isPrimary ?? false,
        isBilling: dto.receivesTaxEmails !== false,
        isActive: dto.isActive !== false,
        metadata: {
          receivesTaxEmails: dto.receivesTaxEmails !== false
        } as Prisma.InputJsonValue
      }
    });
  }

  async updateContact(clientId: string, contactId: string, dto: UpdateOperationContactDto, context: RequestContext) {
    await this.ensureClient(clientId, context);
    const contact = await this.prisma.clientContact.findFirst({ where: { id: contactId, clientId } });
    if (!contact) {
      throw new NotFoundException("Contato nao encontrado");
    }

    return this.prisma.clientContact.update({
      where: { id: contactId },
      data: {
        name: dto.name?.trim() ?? contact.name,
        email: dto.email?.trim().toLowerCase() ?? contact.email,
        role: (dto.role as ClientContactRole | undefined) ?? contact.role,
        isPrimary: dto.isPrimary ?? contact.isPrimary,
        isBilling: dto.receivesTaxEmails ?? this.readContactReceivesTaxEmails(contact.metadata),
        isActive: dto.isActive ?? contact.isActive,
        metadata: {
          receivesTaxEmails: dto.receivesTaxEmails ?? this.readContactReceivesTaxEmails(contact.metadata)
        } as Prisma.InputJsonValue
      }
    });
  }

  async addProviderAccount(clientId: string, dto: OperationClientProviderAccountDto, context: RequestContext) {
    await this.ensureClient(clientId, context);
    const provider = await this.prisma.provider.findFirst({
      where: { code: dto.providerCode.toLowerCase(), status: "ACTIVE" }
    });
    if (!provider) {
      throw new NotFoundException("Provider nao encontrado");
    }

    return this.prisma.clientProviderAccount.create({
      data: {
        tenantId: context.tenantId,
        workspaceId: context.workspaceId,
        clientId,
        providerId: provider.id,
        municipalRegistration: dto.providerIdentifier.trim(),
        status: dto.active === false ? ClientProviderAccountStatus.INACTIVE : ClientProviderAccountStatus.ACTIVE,
        metadata: {
          identifierType: dto.identifierType,
          providerCode: provider.code,
          providerIdentifier: dto.providerIdentifier.trim(),
          ...(dto.metadata ?? {})
        } as Prisma.InputJsonValue
      }
    });
  }

  async updateProviderAccount(
    clientId: string,
    accountId: string,
    dto: UpdateOperationProviderAccountDto,
    context: RequestContext
  ) {
    await this.ensureClient(clientId, context);
    const account = await this.prisma.clientProviderAccount.findFirst({
      where: { id: accountId, clientId, tenantId: context.tenantId, workspaceId: context.workspaceId },
      include: { provider: true }
    });
    if (!account) {
      throw new NotFoundException("Vinculo nao encontrado");
    }

    return this.prisma.clientProviderAccount.update({
      where: { id: accountId },
      data: {
        municipalRegistration: dto.providerIdentifier?.trim() ?? account.municipalRegistration,
        status: dto.active === false ? ClientProviderAccountStatus.INACTIVE : dto.active === true ? ClientProviderAccountStatus.ACTIVE : account.status,
        metadata: {
          ...((account.metadata as Record<string, unknown> | null) ?? {}),
          identifierType: dto.identifierType ?? this.readProviderAccountMetadata(account.metadata).identifierType,
          providerIdentifier: dto.providerIdentifier?.trim() ?? account.municipalRegistration,
          providerCode: account.provider.code,
          ...(dto.metadata ?? {})
        } as Prisma.InputJsonValue
      }
    });
  }

  async deleteProviderAccount(clientId: string, accountId: string, context: RequestContext) {
    await this.ensureClient(clientId, context);
    await this.prisma.clientProviderAccount.update({
      where: { id: accountId },
      data: { status: ClientProviderAccountStatus.INACTIVE }
    });

    return { id: accountId, deleted: true };
  }

  async runManualConsultation(clientId: string, dto: RunOperationConsultationDto, context: RequestContext) {
    const client = await this.ensureClient(clientId, context);
    assertClientOperationalEligibility(client, { action: "manual-consultation" });
    const provider = await this.prisma.provider.findFirst({ where: { code: dto.providerCode.toLowerCase() } });
    if (!provider) {
      throw new NotFoundException("Provider nao encontrado");
    }

    const account = await this.prisma.clientProviderAccount.findFirst({
      where: {
        tenantId: context.tenantId,
        workspaceId: context.workspaceId,
        clientId,
        providerId: provider.id,
        status: ClientProviderAccountStatus.ACTIVE
      }
    });

    if (!account) {
      throw new NotFoundException("ClientProviderAccount nao encontrado");
    }

    return this.consultationExecutionService.create(
      {
        providerCode: provider.code,
        municipalRegistration: account.municipalRegistration,
        metadata: {
          trigger: "manual",
          sendEmail: dto.sendEmail ?? false,
          dryRun: dto.dryRun ?? true,
          force: dto.force ?? false,
          clientId
        }
      },
      {
        tenantId: context.tenantId,
        workspaceId: context.workspaceId,
        correlationId: randomUUID()
      }
    );
  }

  async getClientSummary(context: RequestContext) {
    const clients = await this.prisma.client.findMany({
      where: {
        tenantId: context.tenantId,
        workspaceId: context.workspaceId
      },
      include: {
        providerAccounts: {
          where: { status: ClientProviderAccountStatus.ACTIVE },
          include: { provider: true }
        }
      }
    });

    const operational = clients.filter((client) =>
      client.status === ClientStatus.ACTIVE && !client.processingBlocked && !client.isTest
    );
    const byProviderAccount = {
      GOIANIA: 0,
      APARECIDA_DE_GOIANIA: 0
    };
    const exclusive = {
      onlyGoiania: 0,
      onlyAparecida: 0,
      bothGoianiaAndAparecida: 0,
      withoutTargetProviderAccount: 0
    };

    for (const client of operational) {
      const providerCodes = new Set(client.providerAccounts.map((account) => account.provider.code));
      const hasGoiania = providerCodes.has("goiania");
      const hasAparecida = providerCodes.has("aparecida");

      if (hasGoiania) {
        byProviderAccount.GOIANIA += 1;
      }
      if (hasAparecida) {
        byProviderAccount.APARECIDA_DE_GOIANIA += 1;
      }

      if (hasGoiania && hasAparecida) {
        exclusive.bothGoianiaAndAparecida += 1;
      } else if (hasGoiania) {
        exclusive.onlyGoiania += 1;
      } else if (hasAparecida) {
        exclusive.onlyAparecida += 1;
      } else {
        exclusive.withoutTargetProviderAccount += 1;
      }
    }

    const blocked = clients.filter((client) => client.processingBlocked).length;
    const test = clients.filter((client) => client.isTest).length;

    return {
      total: operational.length,
      totalOperational: operational.length,
      byCity: byProviderAccount,
      byProviderAccount,
      exclusive,
      blocked,
      test,
      updatedAt: new Date().toISOString()
    };
  }

  async listDuplicateClients(context: RequestContext) {
    const clients = await this.prisma.client.findMany({
      where: {
        tenantId: context.tenantId,
        workspaceId: context.workspaceId
      },
      include: {
        contacts: {
          where: { isActive: true },
          orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }]
        },
        providerAccounts: {
          include: { provider: true },
          orderBy: { createdAt: "asc" }
        }
      },
      orderBy: { createdAt: "asc" }
    });

    const clientMap = new Map(clients.map((client) => [client.id, client]));
    const edges = new Map<string, Set<string>>();
    const pairReasons = new Map<string, Set<string>>();

    const connect = (leftId: string, rightId: string, reason: string) => {
      if (leftId === rightId) {
        return;
      }
      const ordered = [leftId, rightId].sort();
      const pairKey = `${ordered[0]}:${ordered[1]}`;
      pairReasons.set(pairKey, new Set([...(pairReasons.get(pairKey) ?? []), reason]));
      edges.set(leftId, new Set([...(edges.get(leftId) ?? []), rightId]));
      edges.set(rightId, new Set([...(edges.get(rightId) ?? []), leftId]));
    };

    const indexBy = <T extends string>(values: Array<{ clientId: string; value: T | null }>, prefix: string) => {
      const buckets = new Map<string, string[]>();
      for (const item of values) {
        if (!item.value) {
          continue;
        }
        const key = `${prefix}:${item.value}`;
        buckets.set(key, [...(buckets.get(key) ?? []), item.clientId]);
      }
      for (const bucket of buckets.values()) {
        if (bucket.length < 2) {
          continue;
        }
        for (let index = 0; index < bucket.length; index += 1) {
          for (let inner = index + 1; inner < bucket.length; inner += 1) {
            connect(bucket[index], bucket[inner], prefix);
          }
        }
      }
    };

    indexBy(
      clients.map((client) => ({ clientId: client.id, value: normalizeEmail(this.readClientMetadata(client.metadata).primaryEmail) })),
      "same-email"
    );
    indexBy(
      clients.map((client) => ({ clientId: client.id, value: normalizePhone(this.readClientMetadata(client.metadata).phone) })),
      "same-phone"
    );
    indexBy(
      clients.flatMap((client) =>
        client.contacts.map((contact) => ({ clientId: client.id, value: normalizeEmail(contact.email) }))
      ),
      "same-contact-email"
    );
    indexBy(
      clients.flatMap((client) =>
        client.providerAccounts.map((account) => ({
          clientId: client.id,
          value: `${account.provider.code}:${normalizeText(account.municipalRegistration)}`
        }))
      ),
      "same-provider-registration"
    );

    for (let index = 0; index < clients.length; index += 1) {
      for (let inner = index + 1; inner < clients.length; inner += 1) {
        const left = clients[index];
        const right = clients[inner];
        const leftName = normalizeText(left.name);
        const rightName = normalizeText(right.name);
        const namesClose =
          leftName && rightName && (leftName === rightName || leftName.includes(rightName) || rightName.includes(leftName));
        const leftPhone = normalizePhone(this.readClientMetadata(left.metadata).phone);
        const rightPhone = normalizePhone(this.readClientMetadata(right.metadata).phone);
        const leftContactEmails = new Set(left.contacts.map((contact) => normalizeEmail(contact.email)).filter(Boolean));
        const rightContactEmails = new Set(right.contacts.map((contact) => normalizeEmail(contact.email)).filter(Boolean));
        const sharedEmail = [...leftContactEmails].some((email) => rightContactEmails.has(email));
        const leftRegs = new Set(left.providerAccounts.map((account) => `${account.provider.code}:${normalizeText(account.municipalRegistration)}`));
        const rightRegs = new Set(right.providerAccounts.map((account) => `${account.provider.code}:${normalizeText(account.municipalRegistration)}`));
        const sharedRegistration = [...leftRegs].some((key) => rightRegs.has(key));
        if (namesClose && (leftPhone === rightPhone || sharedEmail || sharedRegistration)) {
          connect(left.id, right.id, "similar-name-with-supporting-data");
        }
      }
    }

    const visited = new Set<string>();
    const groups: Array<Record<string, unknown>> = [];
    for (const client of clients) {
      if (visited.has(client.id) || !edges.has(client.id)) {
        continue;
      }

      const queue = [client.id];
      const groupIds: string[] = [];
      while (queue.length) {
        const current = queue.shift()!;
        if (visited.has(current)) {
          continue;
        }
        visited.add(current);
        groupIds.push(current);
        for (const next of edges.get(current) ?? []) {
          if (!visited.has(next)) {
            queue.push(next);
          }
        }
      }

      const records = groupIds
        .map((id) => clientMap.get(id))
        .filter((item): item is NonNullable<typeof item> => Boolean(item))
        .map((item) => {
          const metadata = this.readClientMetadata(item.metadata);
          const testSignals = readClientTestSignals({
            name: item.name,
            source: item.source,
            importSource: item.importSource,
            metadata: item.metadata,
            contacts: item.contacts.map((contact) => ({ email: contact.email }))
          });
          return {
            id: item.id,
            name: item.name,
            status: item.status,
            documentRaw: item.document,
            documentMasked: maskDocument(item.document),
            documentType: item.documentType,
            source: item.source,
            importSource: item.importSource,
            isTest: item.isTest,
            processingBlocked: item.processingBlocked,
            processingBlockedReason: item.processingBlockedReason,
            phoneMasked: metadata.phone ? this.maskIdentifier(metadata.phone) : null,
            emailsMasked: [...new Set([metadata.primaryEmail, ...item.contacts.map((contact) => contact.email)].filter(Boolean))].map((email) =>
              this.maskEmail(String(email))
            ),
            providerAccounts: item.providerAccounts.map((account) => ({
              id: account.id,
              providerCode: account.provider.code,
              municipalRegistration: account.municipalRegistration,
              status: account.status
            })),
            testSignals,
            createdAt: item.createdAt.toISOString()
          };
        })
        .sort((left, right) => {
          const leftScore = (left.processingBlocked ? 0 : 20) + (left.isTest ? 0 : 15) + (left.status === "ACTIVE" ? 10 : 0);
          const rightScore = (right.processingBlocked ? 0 : 20) + (right.isTest ? 0 : 15) + (right.status === "ACTIVE" ? 10 : 0);
          return rightScore - leftScore || left.createdAt.localeCompare(right.createdAt);
        });

      const pairMatches = [...pairReasons.entries()]
        .filter(([key]) => {
          const [leftId, rightId] = key.split(":");
          return groupIds.includes(leftId) && groupIds.includes(rightId);
        })
        .flatMap(([, reasons]) => [...reasons]);

      const hasExplicitTest = records.some((record) => record.isTest || record.testSignals.length > 0);
      const hasRealCandidate = records.some((record) => !record.isTest && !record.processingBlocked && record.status === "ACTIVE");
      const exactDuplicate =
        new Set(records.map((record) => `${record.documentType}:${record.documentRaw}`)).size === 1 ||
        pairMatches.includes("same-provider-registration");
      const providerRegistrations = records.flatMap((record) => record.providerAccounts.map((account) => `${account.providerCode}:${account.municipalRegistration}`));
      const providerConflict = new Set(providerRegistrations).size > 1 && pairMatches.includes("same-provider-registration");
      const category = providerConflict
        ? "provider-account-conflict"
        : hasExplicitTest && hasRealCandidate
          ? "real-plus-test-api"
          : exactDuplicate
            ? "exact-duplicate"
            : records.some((record) => !record.documentRaw)
              ? "client-without-sufficient-document"
              : "possible-duplicate";

      groups.push({
        groupKey: groupIds.sort().join(":"),
        category,
        reasons: [...new Set(pairMatches)],
        recommendedPrimaryClientId: records.find((record) => !record.isTest && !record.processingBlocked)?.id ?? records[0]?.id ?? null,
        testCandidateClientIds: records.filter((record) => record.isTest || record.testSignals.length > 0).map((record) => record.id),
        records: records.map(({ documentRaw: _documentRaw, ...record }) => record)
      });
    }

    return {
      totalGroups: groups.length,
      categories: groups.reduce<Record<string, number>>((acc, group) => {
        const key = String(group.category);
        acc[key] = (acc[key] ?? 0) + 1;
        return acc;
      }, {}),
      groups
    };
  }

  async blockDuplicateTestClients(
    clientIds: string[],
    context: RequestContext,
    input?: { reason?: string; markAsTest?: boolean }
  ) {
    const clients = await this.prisma.client.findMany({
      where: {
        tenantId: context.tenantId,
        workspaceId: context.workspaceId,
        id: { in: clientIds }
      }
    });

    const reason = input?.reason?.trim() || "Bloqueado por auditoria de duplicidade operacional";
    const updated: Array<Record<string, unknown>> = [];
    for (const client of clients) {
      const next = await this.prisma.client.update({
        where: { id: client.id },
        data: {
          isTest: input?.markAsTest ?? client.isTest ?? isClientMarkedAsTest(client),
          processingBlocked: true,
          processingBlockedReason: reason,
          metadata: {
            ...((client.metadata as Record<string, unknown> | null) ?? {}),
            duplicateAudit: {
              lastAction: "BLOCK_TEST_DUPLICATE",
              reason,
              at: new Date().toISOString()
            }
          } as Prisma.InputJsonValue
        }
      });
      updated.push({
        id: next.id,
        name: next.name,
        isTest: next.isTest,
        processingBlocked: next.processingBlocked,
        processingBlockedReason: next.processingBlockedReason
      });
    }

    return {
      updatedCount: updated.length,
      reason,
      clients: updated
    };
  }

  async listExecutions(
    filters: Record<string, string | undefined>,
    context: RequestContext,
    limit = 100
  ) {
    const where: Prisma.ConsultationWhereInput = {
      tenantId: context.tenantId,
      workspaceId: context.workspaceId
    };
    if (filters.status) {
      where.status = filters.status as ConsultationStatus;
    }
    if (filters.provider) {
      where.provider = { code: filters.provider.toLowerCase() };
    }
    if (filters.providerCode) {
      where.provider = { code: filters.providerCode.toLowerCase() };
    }
    if (filters.date) {
      const start = new Date(`${filters.date}T00:00:00.000Z`);
      const end = new Date(`${filters.date}T23:59:59.999Z`);
      where.createdAt = { gte: start, lte: end };
    }
    if (filters.startDate || filters.endDate) {
      const start = filters.startDate ? new Date(`${filters.startDate}T00:00:00.000Z`) : undefined;
      const end = filters.endDate ? new Date(`${filters.endDate}T23:59:59.999Z`) : undefined;
      where.createdAt = {
        ...(start ? { gte: start } : {}),
        ...(end ? { lte: end } : {})
      };
    }

    const consultations = await this.prisma.consultation.findMany({
      where,
      include: {
        provider: true,
        normalizedDebts: true,
        emailDispatches: { include: { attachments: true }, orderBy: { createdAt: "desc" } },
        executionEvents: { orderBy: { createdAt: "asc" } }
      },
      orderBy: { createdAt: "desc" },
      take: limit
    });

    const accounts = await this.prisma.clientProviderAccount.findMany({
      where: { tenantId: context.tenantId, workspaceId: context.workspaceId },
      include: { client: true, provider: true }
    });
    const accountMap = new Map(accounts.map((item) => [`${item.providerId}:${item.municipalRegistration}`, item]));

    return consultations
      .map((consultation) => {
        const match = accountMap.get(`${consultation.providerId}:${consultation.municipalRegistration}`);
        const latestEmail = consultation.emailDispatches[0] ?? null;
        const latestErrorEvent = [...consultation.executionEvents].reverse().find((item) => item.level === "ERROR");
        const totalAmount = consultation.normalizedDebts.reduce(
          (sum, debt) => sum + Number(debt.totalAmount),
          0
        );
        return {
          executionId: consultation.id,
          batchId: this.readBatchId(consultation.metadata),
          consultationId: consultation.id,
          providerCode: consultation.provider.code,
          clientId: match?.clientId ?? null,
          clientName: match?.client.name ?? null,
          startedAt: consultation.startedAt?.toISOString() ?? consultation.createdAt.toISOString(),
          finishedAt: consultation.completedAt?.toISOString() ?? consultation.failedAt?.toISOString() ?? null,
          status: consultation.status,
          debtsCount: consultation.normalizedDebts.length,
          totalAmount,
          emailStatus: latestEmail?.status ?? null,
          emailSent: latestEmail ? !["FAILED", "DRY_RUN"].includes(latestEmail.status) : false,
          attachmentsCount: latestEmail?.attachments.length ?? 0,
          errorCode: this.readErrorCode(latestErrorEvent?.metadata),
          errorMessage: latestErrorEvent?.message ?? consultation.errorMessage ?? null,
          logsPath: this.readMetadataString(consultation.metadata, "logsPath"),
          reportPath: this.readMetadataString(consultation.metadata, "reportPath"),
          outcomeCategory:
            consultation.status === "SUCCESS" || consultation.status === "PARTIAL_SUCCESS"
              ? latestEmail?.status && !["FAILED", "DRY_RUN", "READY", "PENDING"].includes(latestEmail.status)
                ? "Consulta ok, e-mail enviado"
                : "Consulta ok, e-mail bloqueado"
              : latestErrorEvent?.message?.toLowerCase().includes("timeout")
                ? "Provider degradado"
                : "Consulta falhou"
        };
      })
      .filter((item) => !filters.client || item.clientName?.toLowerCase().includes(filters.client.toLowerCase()))
      .filter((item) => !filters.clientName || item.clientName?.toLowerCase().includes(filters.clientName.toLowerCase()))
      .filter((item) => {
        if (filters.hasError === "true" && !item.errorMessage) {
          return false;
        }
        if (filters.hasError === "false" && item.errorMessage) {
          return false;
        }
        if (filters.withDebts === "true" && item.debtsCount <= 0) {
          return false;
        }
        if (filters.withDebts === "false" && item.debtsCount > 0) {
          return false;
        }
        if (filters.emailSent === "true" && !item.emailSent) {
          return false;
        }
        if (filters.emailSent === "false" && item.emailSent) {
          return false;
        }
        return true;
      });
  }

  async getExecution(id: string, context: RequestContext) {
    const consultation = await this.prisma.consultation.findFirst({
      where: { id, tenantId: context.tenantId, workspaceId: context.workspaceId },
      include: {
        provider: true,
        normalizedDebts: true,
        executionEvents: { orderBy: { createdAt: "asc" } },
        rawPayloads: { orderBy: { createdAt: "asc" } },
        evidences: { orderBy: { createdAt: "asc" } },
        emailDispatches: { include: { attachments: true, events: true }, orderBy: { createdAt: "desc" } }
      }
    });
    if (!consultation) {
      throw new NotFoundException("Execucao nao encontrada");
    }

    const account = await this.prisma.clientProviderAccount.findFirst({
      where: {
        tenantId: context.tenantId,
        workspaceId: context.workspaceId,
        providerId: consultation.providerId,
        municipalRegistration: consultation.municipalRegistration
      },
      include: { client: true }
    });

    return {
      executionId: consultation.id,
      consultationId: consultation.id,
      batchId: this.readBatchId(consultation.metadata),
      client: account?.client ?? null,
      provider: consultation.provider,
      identifierUsed: this.maskIdentifier(consultation.municipalRegistration),
      status: consultation.status,
      debts: consultation.normalizedDebts,
      pdfsCaptured: consultation.evidences.filter((item) => item.evidenceType.includes("PDF")),
      emailDispatches: consultation.emailDispatches,
      providerMessageId: consultation.emailDispatches[0]?.providerMessageId ?? null,
      logsPath: this.readMetadataString(consultation.metadata, "logsPath"),
      reportPath: this.readMetadataString(consultation.metadata, "reportPath"),
      events: consultation.executionEvents,
      rawPayloads: consultation.rawPayloads,
      evidences: consultation.evidences
    };
  }

  async listDailyResults(context: RequestContext) {
    const root = path.resolve(process.cwd(), "storage", "reports", "daily");
    const files = (await this.walkJsonFiles(root)).filter((filePath) =>
      filePath.endsWith("daily-tax-batch-summary.json")
      || filePath.endsWith("daily-municipal-validation-summary.json")
    );
    const results = await Promise.all(files.map(async (filePath) => {
      const raw = await fs.readFile(filePath, "utf8");
      const json = JSON.parse(raw) as Record<string, unknown>;
      const totals = (json.totals as Record<string, unknown> | null) ?? {};
      const cities = (json.cities as Record<string, Record<string, unknown> | null> | null) ?? {};
      const aparecida = cities.APARECIDA_DE_GOIANIA ?? null;
      const goiania = cities.GOIANIA ?? null;
      return {
        date: String(json.date ?? path.basename(path.dirname(path.dirname(filePath)))),
        dailyRunId: String(json.dailyRunId ?? json.date ?? path.basename(path.dirname(path.dirname(filePath)))),
        batchId: String(json.batchId ?? ""),
        jobId: String(json.jobId ?? ""),
        trigger: String(json.trigger ?? "manual"),
        startedAt: String(json.startedAt ?? ""),
        finishedAt: String(json.finishedAt ?? ""),
        status: String(json.status ?? "unknown"),
        cityOrder: Array.isArray(json.cityOrder) ? json.cityOrder : [],
        cityInProgress: typeof json.cityInProgress === "string" ? json.cityInProgress : null,
        totalProcessed: Number(json.totalProcessed ?? totals.eligible ?? json.clientsProcessed ?? 0),
        totalConsulted: Number(totals.consulted ?? json.consultationsCreated ?? 0),
        totalWithDebts: Number(json.totalWithDebts ?? totals.withDebts ?? json.debtsFound ?? 0),
        totalWithoutDebts: Number(json.totalWithoutDebts ?? totals.noDebts ?? 0),
        totalEmailsQueued: Number(json.totalEmailsQueued ?? totals.dispatchesCreated ?? json.emailsQueued ?? 0),
        totalEmailsSent: Number(json.totalEmailsSent ?? totals.sent ?? json.emailsSent ?? 0),
        totalEmailsFailed: Number(json.totalEmailsFailed ?? totals.errors ?? json.emailsFailed ?? 0),
        totalEmailsSkipped: Number(json.totalEmailsSkipped ?? totals.blocked ?? json.emailsSkipped ?? 0),
        totalFailures: Number(json.totalFailures ?? totals.errors ?? (Array.isArray(json.errors) ? json.errors.length : Number(json.errors ?? 0))),
        totalPdfsAttached: Number(json.totalPdfsAttached ?? totals.pdfValid ?? json.attachmentsSent ?? 0),
        operationSummaryEmailSent: Boolean(json.operationSummaryEmailSent ?? false),
        operationSummaryProviderMessageId: json.operationSummaryProviderMessageId ? String(json.operationSummaryProviderMessageId) : null,
        dailyReportPath: filePath,
        markdownReportPath: typeof json.markdownReportPath === "string" ? json.markdownReportPath : null,
        logPath: String(json.logPath ?? ""),
        executionIds: Array.isArray(json.executionIds) ? json.executionIds : [],
        consultationIds: Array.isArray(json.consultationIds) ? json.consultationIds : [],
        emailDispatchIds: Array.isArray(json.emailDispatchIds) ? json.emailDispatchIds : [],
        providerMessageIds: Array.isArray(json.providerMessageIds) ? json.providerMessageIds : [],
        blockedTypes: (json.blockedTypes as Record<string, number> | null) ?? {},
        failureTypes: (json.failureTypes as Record<string, number> | null) ?? {},
        aparecidaStatus: typeof aparecida?.status === "string" ? aparecida.status : null,
        goianiaStatus: typeof goiania?.status === "string" ? goiania.status : null,
        aparecida: aparecida ? {
          status: typeof aparecida.status === "string" ? aparecida.status : null,
          stats: (aparecida.stats as Record<string, unknown> | null) ?? {}
        } : null,
        goiania: goiania ? {
          status: typeof goiania.status === "string" ? goiania.status : null,
          stats: (goiania.stats as Record<string, unknown> | null) ?? {}
        } : null
      };
    }));

    return results.sort((a, b) => {
      const dateCompare = b.date.localeCompare(a.date);
      if (dateCompare !== 0) {
        return dateCompare;
      }

      const aTime = Date.parse(a.finishedAt || a.startedAt || "");
      const bTime = Date.parse(b.finishedAt || b.startedAt || "");
      return (Number.isFinite(bTime) ? bTime : 0) - (Number.isFinite(aTime) ? aTime : 0);
    });
  }

  async getDailyResult(date: string) {
    const items = await this.listDailyResults({ tenantId: "", workspaceId: "" });
    return items.filter((item) => item.date === date);
  }

  async listBatchClients(batchId: string, filters: BatchClientFilters, context: RequestContext) {
    const consultations = await this.prisma.consultation.findMany({
      where: {
        tenantId: context.tenantId,
        workspaceId: context.workspaceId,
        OR: [
          { metadata: { path: ["batchId"], equals: batchId } },
          { metadata: { path: ["dailyBatch", "batchId"], equals: batchId } }
        ],
        ...(filters.provider ? { provider: { code: filters.provider.toLowerCase() } } : {}),
        ...(filters.status ? { status: filters.status as ConsultationStatus } : {})
      },
      include: {
        provider: true,
        normalizedDebts: true,
        evidences: {
          select: {
            id: true,
            evidenceType: true
          }
        },
        emailDispatches: {
          include: {
            attachments: {
              select: {
                id: true
              }
            }
          },
          orderBy: { createdAt: "desc" }
        },
        executionEvents: { orderBy: { createdAt: "asc" } }
      },
      orderBy: { createdAt: "desc" }
    });

    const accounts = await this.prisma.clientProviderAccount.findMany({
      where: { tenantId: context.tenantId, workspaceId: context.workspaceId },
      include: { client: true, provider: true }
    });
    const accountMap = new Map(accounts.map((item) => [`${item.providerId}:${item.municipalRegistration}`, item]));

    const filtered = consultations
      .map((consultation) => this.mapBatchClientItem(consultation, accountMap))
      .filter((item) => !filters.outcome || item.operationalOutcome === filters.outcome)
      .filter((item) => this.matchesBatchClientSearch(item, filters.search));

    const page = this.readPositiveInt(filters.page, 1);
    const pageSize = Math.min(this.readPositiveInt(filters.pageSize, 50), 500);
    const start = (page - 1) * pageSize;
    const pagedItems = filtered.slice(start, start + pageSize);

    return {
      batchId,
      totals: {
        total: filtered.length,
        success: filtered.filter((item) => item.operationalOutcome === "SUCCESS").length,
        manualReview: filtered.filter((item) => item.operationalOutcome === "MANUAL_REVIEW").length,
        blocked: filtered.filter((item) => item.operationalOutcome === "BLOCKED").length,
        providerUnavailable: filtered.filter((item) => item.operationalOutcome === "PROVIDER_UNAVAILABLE").length,
        retryLater: filtered.filter((item) => item.operationalOutcome === "RETRY_LATER").length,
        pending: filtered.filter((item) => item.operationalOutcome === "PENDING").length
      },
      page,
      pageSize,
      items: pagedItems
    };
  }

  async exportBatchClientsCsv(batchId: string, filters: Omit<BatchClientFilters, "page" | "pageSize">, context: RequestContext) {
    const data = await this.listBatchClients(
      batchId,
      {
        ...filters,
        page: "1",
        pageSize: "100000"
      },
      context
    );

    const header = [
      "consultationId",
      "clientId",
      "clientName",
      "providerCode",
      "municipalRegistration",
      "status",
      "operationalOutcome",
      "errorCode",
      "errorMessage",
      "reviewReason",
      "hasDebts",
      "hasPdf",
      "sent",
      "simulatedDispatch",
      "createdAt",
      "startedAt",
      "finishedAt"
    ];

    const rows = data.items.map((item: Record<string, unknown>) => [
      item.consultationId,
      item.clientId,
      item.clientName,
      item.providerCode,
      item.municipalRegistration,
      item.status,
      item.operationalOutcome,
      item.errorCode,
      item.errorMessage,
      item.reviewReason,
      item.hasDebts,
      item.hasPdf,
      item.sent,
      item.simulatedDispatch,
      item.createdAt,
      item.startedAt,
      item.finishedAt
    ]);

    return [header, ...rows]
      .map((columns) => columns.map((value) => this.toCsvCell(value)).join(","))
      .join("\n");
  }

  async listAlerts(context: RequestContext, limit = 100) {
    const events = await this.prisma.executionEvent.findMany({
      where: {
        tenantId: context.tenantId,
        workspaceId: context.workspaceId,
        level: "ERROR"
      },
      include: {
        consultation: {
          include: { provider: true }
        }
      },
      orderBy: { createdAt: "desc" },
      take: limit
    });

    const accounts = await this.prisma.clientProviderAccount.findMany({
      where: { tenantId: context.tenantId, workspaceId: context.workspaceId },
      include: { client: true }
    });
    const accountMap = new Map(accounts.map((item) => [`${item.providerId}:${item.municipalRegistration}`, item.client.name]));

    return events.map((event) => ({
      id: event.id,
      executionId: event.consultationId ?? null,
      date: event.createdAt.toISOString(),
      severity: event.level,
      provider: event.consultation?.provider?.code ?? this.readMetadataString(event.metadata, "providerCode"),
      client: event.consultation
        ? accountMap.get(`${event.consultation.providerId}:${event.consultation.municipalRegistration}`) ?? null
        : null,
      error: event.message,
      status: this.readMetadataString(event.metadata, "alertStatus") ?? "novo",
      action: this.readMetadataString(event.metadata, "recommendedAction") ?? "Ver detalhes da execucao"
    }));
  }

  async getProviders() {
    const providers = await this.prisma.provider.findMany({
      where: { status: "ACTIVE" },
      orderBy: { name: "asc" }
    });
    return providers.map((provider) => ({
      id: provider.id,
      code: provider.code,
      name: provider.name,
      status: provider.status,
      identifierLabel: provider.code === "aparecida" ? "CNPJ/CPF do contribuinte" : "Inscricao municipal / imobiliaria",
      identifierType: provider.code === "aparecida" ? "cpf_cnpj" : "inscricao_municipal"
    }));
  }

  private async ensureClient(id: string, context: RequestContext) {
    const client = await this.prisma.client.findFirst({
      where: { id, tenantId: context.tenantId, workspaceId: context.workspaceId }
    });
    if (!client) {
      throw new NotFoundException("Cliente nao encontrado");
    }
    return client;
  }

  private ensureReceivingContact(contacts: OperationClientContactDto[]) {
    const hasActive = contacts.some((item) => item.isActive !== false && item.receivesTaxEmails !== false);
    if (!hasActive) {
      throw new BadRequestException("Cliente precisa de ao menos um contato ativo que receba taxas");
    }
  }

  private async resolveProviders(accounts: OperationClientProviderAccountDto[]) {
    const providers = await this.prisma.provider.findMany({
      where: { code: { in: accounts.map((item) => item.providerCode.toLowerCase()) } }
    });
    return new Map(providers.map((item) => [item.code.toLowerCase(), item]));
  }

  private mapContact(contact: {
    id: string;
    name: string | null;
    email: string;
    role: string;
    isPrimary: boolean;
    isActive: boolean;
    metadata: unknown;
  }) {
    return {
      id: contact.id,
      name: contact.name,
      email: contact.email,
      role: contact.role,
      isPrimary: contact.isPrimary,
      isActive: contact.isActive,
      receivesTaxEmails: this.readContactReceivesTaxEmails(contact.metadata)
    };
  }

  private mapProviderAccount(account: {
    id: string;
    municipalRegistration: string;
    status: string;
    metadata: unknown;
    provider: { id: string; code: string; name: string };
  }) {
    const metadata = this.readProviderAccountMetadata(account.metadata);
    return {
      id: account.id,
      providerId: account.provider.id,
      providerCode: account.provider.code,
      providerName: account.provider.name,
      providerIdentifier: metadata.providerIdentifier ?? account.municipalRegistration,
      identifierType: metadata.identifierType ?? "inscricao_municipal",
      status: account.status
    };
  }

  private async getSchedulerSnapshot() {
    const root = path.resolve(process.cwd(), "storage", "reports", "daily");
    const stateFile = path.join(root, "scheduler-status.json");
    try {
      const content = JSON.parse(await fs.readFile(stateFile, "utf8")) as Record<string, unknown>;
      return {
        status: String(content.status ?? "unknown"),
        nextExecutionAt: (content.nextExecutionAt as string | null) ?? null,
        dailyRunId: (content.dailyRunId as string | null) ?? null,
        cityInProgress: (content.cityInProgress as string | null) ?? null,
        cityOrder: Array.isArray(content.cityOrder) ? content.cityOrder : [],
        queueName: String(content.queueName ?? process.env.DAILY_BATCH_QUEUE_NAME ?? "daily-tax-batch"),
        waitingJobs: Number(content.waitingJobs ?? 0),
        failedJobs: Number(content.failedJobs ?? 0),
        completedJobs: Number(content.completedJobs ?? 0),
        emailWaitingJobs: Number(content.emailWaitingJobs ?? 0),
        emailFailedJobs: Number(content.emailFailedJobs ?? 0),
        emailCompletedJobs: Number(content.emailCompletedJobs ?? 0),
        redisVersion: String(content.redisVersion ?? "unknown")
      };
    } catch {
      return {
        status: this.readBoolean("DAILY_BATCH_ENABLED", false) ? "enabled" : "disabled",
        nextExecutionAt: null,
        dailyRunId: null,
        cityInProgress: null,
        cityOrder: [],
        queueName: process.env.DAILY_BATCH_QUEUE_NAME ?? "daily-tax-batch",
        waitingJobs: 0,
        failedJobs: 0,
        completedJobs: 0,
        emailWaitingJobs: 0,
        emailFailedJobs: 0,
        emailCompletedJobs: 0,
        redisVersion: "unknown"
      };
    }
  }

  private async walkJsonFiles(root: string): Promise<string[]> {
    try {
      const entries = await fs.readdir(root, { withFileTypes: true });
      const files = await Promise.all(entries.map(async (entry) => {
        const fullPath = path.join(root, entry.name);
        if (entry.isDirectory()) {
          return this.walkJsonFiles(fullPath);
        }
        return fullPath.endsWith(".json") ? [fullPath] : [];
      }));
      return files.flat();
    } catch {
      return [];
    }
  }

  private readClientMetadata(value: unknown) {
    const metadata = (value as Record<string, unknown> | null) ?? {};
    return {
      phone: typeof metadata.phone === "string" ? metadata.phone : null,
      receivesTaxEmails: metadata.receivesTaxEmails !== false,
      primaryEmail: typeof metadata.primaryEmail === "string" ? metadata.primaryEmail : null
    };
  }

  private mapBatchClientItem(
    consultation: Prisma.ConsultationGetPayload<{
      include: {
        provider: true;
        normalizedDebts: true;
        evidences: {
          select: {
            id: true;
            evidenceType: true;
          };
        };
        emailDispatches: {
          include: {
            attachments: {
              select: {
                id: true;
              };
            };
          };
        };
        executionEvents: true;
      };
    }>,
    accountMap: Map<string, Prisma.ClientProviderAccountGetPayload<{ include: { client: true; provider: true } }>>
  ) {
    const account = accountMap.get(`${consultation.providerId}:${consultation.municipalRegistration}`);
    const latestEmail = consultation.emailDispatches[0] ?? null;
    const latestErrorEvent = [...consultation.executionEvents].reverse().find((item) => item.level === "ERROR") ?? null;
    const errorCode = this.readErrorCode(latestErrorEvent?.metadata);
    const errorMessage = latestErrorEvent?.message ?? consultation.errorMessage ?? null;
    const hasDebts = consultation.normalizedDebts.length > 0;
    const hasPdf = consultation.evidences.some((item) => String(item.evidenceType).includes("PDF"));
    const sent = Boolean(latestEmail && !["FAILED", "DRY_RUN", "READY", "PENDING", "CANCELLED"].includes(latestEmail.status));
    const simulatedDispatch = latestEmail?.status === "DRY_RUN" || this.readMetadataBoolean(latestEmail?.metadata, "simulatedDispatch");
    const metadata = (consultation.metadata as Record<string, unknown> | null) ?? {};
    const operationalOutcome = classifyOperationalOutcome({
      status: consultation.status,
      hasDebts,
      hasPdf,
      sent,
      simulatedDispatch,
      errorCode,
      errorMessage,
      metadata
    });
    const reviewReason = deriveReviewReason({
      status: consultation.status,
      hasDebts,
      hasPdf,
      sent,
      simulatedDispatch,
      errorCode,
      errorMessage,
      metadata
    }, operationalOutcome);

    return {
      consultationId: consultation.id,
      clientId: account?.clientId ?? null,
      clientName: account?.client.name ?? null,
      providerCode: consultation.provider.code,
      cityCode: this.readMetadataString(consultation.metadata, "cityCode"),
      municipalRegistration: this.maskIdentifier(consultation.municipalRegistration),
      status: consultation.status,
      operationalOutcome,
      errorCode,
      errorMessage,
      reviewReason,
      blockedReason: consultation.dlqReason ?? null,
      needsManualReview: needsManualReview(operationalOutcome),
      hasDebts,
      hasPdf,
      sent,
      simulatedDispatch,
      createdAt: consultation.createdAt.toISOString(),
      startedAt: consultation.startedAt?.toISOString() ?? null,
      finishedAt: consultation.completedAt?.toISOString() ?? consultation.failedAt?.toISOString() ?? null,
      evidenceCount: consultation.evidences.length,
      latestEvidenceId: consultation.evidences[0]?.id ?? null,
      logsPath: this.readMetadataString(consultation.metadata, "logsPath"),
      reportPath: this.readMetadataString(consultation.metadata, "reportPath")
    };
  }

  private matchesBatchClientSearch(
    item: {
      consultationId: string;
      clientName: string | null;
      providerCode: string;
      municipalRegistration: string;
      errorCode: string | null;
      errorMessage: string | null;
      reviewReason: string | null;
    },
    search: string | undefined
  ) {
    if (!search?.trim()) {
      return true;
    }

    const normalized = search.trim().toLowerCase();
    return [
      item.consultationId,
      item.clientName ?? "",
      item.providerCode,
      item.municipalRegistration,
      item.errorCode ?? "",
      item.errorMessage ?? "",
      item.reviewReason ?? ""
    ].some((value) => value.toLowerCase().includes(normalized));
  }

  private readProviderAccountMetadata(value: unknown) {
    const metadata = (value as Record<string, unknown> | null) ?? {};
    return {
      identifierType: typeof metadata.identifierType === "string" ? metadata.identifierType : null,
      providerIdentifier: typeof metadata.providerIdentifier === "string" ? metadata.providerIdentifier : null
    };
  }

  private readContactReceivesTaxEmails(value: unknown) {
    const metadata = (value as Record<string, unknown> | null) ?? {};
    return metadata.receivesTaxEmails !== false;
  }

  private readBoolean(key: string, fallback: boolean) {
    const value = process.env[key]?.trim().toLowerCase();
    if (!value) {
      return fallback;
    }
    return value === "true";
  }

  private startOfDay() {
    const now = new Date();
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0));
  }

  private readBatchId(value: unknown) {
    const metadata = (value as Record<string, unknown> | null) ?? {};
    if (typeof metadata.batchId === "string") {
      return metadata.batchId;
    }
    if (metadata.dailyBatch && typeof (metadata.dailyBatch as Record<string, unknown>).batchId === "string") {
      return String((metadata.dailyBatch as Record<string, unknown>).batchId);
    }
    return null;
  }

  private readMetadataString(value: unknown, key: string) {
    const metadata = (value as Record<string, unknown> | null) ?? {};
    return typeof metadata[key] === "string" ? String(metadata[key]) : null;
  }

  private readMetadataBoolean(value: unknown, key: string) {
    const metadata = (value as Record<string, unknown> | null) ?? {};
    return metadata[key] === true;
  }

  private readErrorCode(value: unknown) {
    const metadata = (value as Record<string, unknown> | null) ?? {};
    return typeof metadata.errorCode === "string" ? metadata.errorCode : null;
  }

  private readPositiveInt(value: string | undefined, fallback: number) {
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed <= 0) {
      return fallback;
    }
    return parsed;
  }

  private toCsvCell(value: unknown) {
    const normalized = value == null ? "" : String(value);
    return `"${normalized.replace(/"/g, "\"\"")}"`;
  }

  private maskIdentifier(value: string) {
    if (value.length <= 4) {
      return value;
    }
    return `${value.slice(0, 2)}***${value.slice(-2)}`;
  }

  private maskEmail(value: string) {
    const [local, domain] = value.split("@");
    if (!local || !domain) {
      return value;
    }
    return `${local.slice(0, 2)}***@${domain}`;
  }
}
