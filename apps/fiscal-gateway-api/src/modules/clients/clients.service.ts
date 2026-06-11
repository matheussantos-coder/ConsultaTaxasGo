import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException
} from "@nestjs/common";
import {
  CLIENT_PROVIDER_ACCOUNT_STATUSES,
  CLIENT_STATUSES,
  type ClientRecord
} from "@fiscal/shared";
import { ClientContactRole, ClientDocumentType, Prisma } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { CreateClientDto } from "../../domains/clients/dto/create-client.dto";
import { CreateClientContactDto } from "../../domains/clients/dto/create-client-contact.dto";
import { CreateClientProviderAccountDto } from "../../domains/clients/dto/create-client-provider-account.dto";
import { isValidDocument, normalizeDocument } from "./client-validation.util";

@Injectable()
export class ClientsService {
  constructor(private readonly prisma: PrismaService) {}

  async create(dto: CreateClientDto, context: { tenantId: string; workspaceId: string }) {
    const document = normalizeDocument(dto.document);

    if (!isValidDocument(document, dto.documentType as "CPF" | "CNPJ")) {
      throw new BadRequestException("Documento invalido");
    }

    const duplicate = await this.prisma.client.findFirst({
      where: {
        tenantId: context.tenantId,
        workspaceId: context.workspaceId,
        document,
        documentType: dto.documentType as ClientDocumentType
      }
    });

    if (duplicate) {
      throw new ConflictException("Cliente ja cadastrado para este workspace");
    }

    const client = await this.prisma.client.create({
      data: {
        tenantId: context.tenantId,
        workspaceId: context.workspaceId,
        taxpayerId: dto.taxpayerId,
        name: dto.name.trim(),
        document,
        documentType: dto.documentType as ClientDocumentType,
        status: CLIENT_STATUSES.ACTIVE,
        metadata: dto.metadata as Prisma.InputJsonValue | undefined
      }
    });

    return this.mapClient(client);
  }

  async list(context: { tenantId: string; workspaceId: string }) {
    const clients = await this.prisma.client.findMany({
      where: {
        tenantId: context.tenantId,
        workspaceId: context.workspaceId
      },
      include: {
        contacts: {
          orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }]
        },
        providerAccounts: {
          include: {
            provider: {
              select: {
                code: true,
                name: true
              }
            }
          },
          orderBy: {
            createdAt: "desc"
          }
        },
        emailDispatches: {
          orderBy: {
            createdAt: "desc"
          },
          take: 20
        }
      },
      orderBy: {
        createdAt: "desc"
      }
    });

    return clients.map((client) => ({
      ...this.mapClient(client),
      contacts: client.contacts,
      providerAccounts: client.providerAccounts.map((account) => ({
        ...account,
        providerCode: account.provider.code,
        providerName: account.provider.name
      })),
      emailDispatches: client.emailDispatches.map((dispatch) => ({
        id: dispatch.id,
        status: dispatch.status,
        templateKey: dispatch.templateKey,
        subject: dispatch.subject,
        createdAt: dispatch.createdAt,
        providerName: dispatch.providerName
      }))
    }));
  }

  async getById(id: string, context: { tenantId: string; workspaceId: string }) {
    const client = await this.prisma.client.findFirst({
      where: {
        id,
        tenantId: context.tenantId,
        workspaceId: context.workspaceId
      },
      include: {
        contacts: {
          orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }]
        },
        providerAccounts: {
          include: {
            provider: {
              select: {
                code: true,
                name: true
              }
            }
          },
          orderBy: {
            createdAt: "desc"
          }
        },
        emailDispatches: {
          include: {
            attachments: true,
            events: {
              orderBy: {
                eventAt: "asc"
              }
            }
          },
          orderBy: {
            createdAt: "desc"
          }
        }
      }
    });

    if (!client) {
      throw new NotFoundException("Cliente nao encontrado");
    }

    return {
      ...this.mapClient(client),
      contacts: client.contacts,
      providerAccounts: client.providerAccounts.map((account) => ({
        ...account,
        providerCode: account.provider.code,
        providerName: account.provider.name
      })),
      emailDispatches: client.emailDispatches
    };
  }

  async addContact(
    clientId: string,
    dto: CreateClientContactDto,
    context: { tenantId: string; workspaceId: string }
  ) {
    const client = await this.ensureClient(clientId, context);
    const email = dto.email.trim().toLowerCase();

    const duplicate = await this.prisma.clientContact.findFirst({
      where: {
        clientId: client.id,
        email
      }
    });

    if (duplicate) {
      throw new ConflictException("Contato ja cadastrado para este cliente");
    }

    return this.prisma.$transaction(async (tx) => {
      if (dto.isPrimary ?? false) {
        await tx.clientContact.updateMany({
          where: {
            clientId: client.id
          },
          data: {
            isPrimary: false
          }
        });
      }

      return tx.clientContact.create({
        data: {
          clientId: client.id,
          email,
          name: dto.name?.trim(),
          role: dto.role as ClientContactRole,
          isPrimary: dto.isPrimary ?? false,
          isBilling: dto.isBilling ?? false,
          isActive: dto.isActive ?? true,
          metadata: dto.metadata as Prisma.InputJsonValue | undefined
        }
      });
    });
  }

  async addProviderAccount(
    clientId: string,
    dto: CreateClientProviderAccountDto,
    context: { tenantId: string; workspaceId: string }
  ) {
    const client = await this.ensureClient(clientId, context);

    const provider = await this.prisma.provider.findUnique({
      where: {
        id: dto.providerId
      }
    });

    if (!provider) {
      throw new NotFoundException("Provider nao encontrado");
    }

    const duplicate = await this.prisma.clientProviderAccount.findFirst({
      where: {
        tenantId: context.tenantId,
        workspaceId: context.workspaceId,
        providerId: dto.providerId,
        municipalRegistration: dto.municipalRegistration.trim()
      }
    });

    if (duplicate) {
      throw new ConflictException("Provider account ja cadastrada para esta inscricao municipal");
    }

    return this.prisma.clientProviderAccount.create({
      data: {
        tenantId: context.tenantId,
        workspaceId: context.workspaceId,
        clientId: client.id,
        providerId: dto.providerId,
        municipalRegistration: dto.municipalRegistration.trim(),
        taxpayerId: dto.taxpayerId,
        externalAccountRef: dto.externalAccountRef?.trim(),
        status: CLIENT_PROVIDER_ACCOUNT_STATUSES.ACTIVE,
        metadata: dto.metadata as Prisma.InputJsonValue | undefined
      }
    });
  }

  async ensureClient(id: string, context: { tenantId: string; workspaceId: string }) {
    const client = await this.prisma.client.findFirst({
      where: {
        id,
        tenantId: context.tenantId,
        workspaceId: context.workspaceId
      }
    });

    if (!client) {
      throw new NotFoundException("Cliente nao encontrado");
    }

    return client;
  }

  private mapClient(client: {
    id: string;
    tenantId: string;
    workspaceId: string;
    taxpayerId: string | null;
    name: string;
    document: string;
    documentType: ClientDocumentType;
    status: string;
    metadata: unknown;
    createdAt: Date;
    updatedAt: Date;
  }): ClientRecord {
    return {
      id: client.id,
      tenantId: client.tenantId,
      workspaceId: client.workspaceId,
      taxpayerId: client.taxpayerId,
      name: client.name,
      document: client.document,
      documentType: client.documentType,
      status: client.status as ClientRecord["status"],
      metadata: (client.metadata as Record<string, unknown> | null) ?? null,
      createdAt: client.createdAt.toISOString(),
      updatedAt: client.updatedAt.toISOString()
    };
  }
}
