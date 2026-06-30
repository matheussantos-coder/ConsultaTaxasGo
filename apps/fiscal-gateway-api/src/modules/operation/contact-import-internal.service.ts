import { Injectable } from "@nestjs/common";
import { ClientContactRole, ClientProviderAccountStatus, ClientStatus, ClientDocumentType, Prisma } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";

interface ImportProviderAccountPayload {
  providerCode: "goiania" | "aparecida";
  providerIdentifier: string;
  identifierType: "inscricao_municipal" | "cpf_cnpj";
  metadata: Record<string, unknown>;
}

interface ImportClientPayload {
  existingClientId?: string | null;
  name: string;
  legalName?: string | null;
  email?: string | null;
  phone?: string | null;
  cpf?: string | null;
  cnpj?: string | null;
  primaryDocument: string;
  primaryDocumentType: "CPF" | "CNPJ";
  state?: string | null;
  metadata: Record<string, unknown>;
  providerAccounts: ImportProviderAccountPayload[];
}

@Injectable()
export class ContactImportInternalService {
  constructor(private readonly prisma: PrismaService) {}

  async listClients(context: { tenantId: string; workspaceId: string }) {
    const clients = await this.prisma.client.findMany({
      where: {
        tenantId: context.tenantId,
        workspaceId: context.workspaceId
      },
      include: {
        contacts: true,
        providerAccounts: {
          include: {
            provider: true
          }
        }
      }
    });

    return clients.map((client) => ({
      id: client.id,
      name: client.name,
      document: client.document,
      documentType: client.documentType,
      status: client.status,
      metadata: (client.metadata as Record<string, unknown> | null) ?? {},
      source: client.source,
      importSource: client.importSource,
      isTest: client.isTest,
      processingBlocked: client.processingBlocked,
      processingBlockedReason: client.processingBlockedReason,
      contacts: client.contacts.map((contact) => ({
        id: contact.id,
        email: contact.email,
        name: contact.name,
        isPrimary: contact.isPrimary,
        isBilling: contact.isBilling,
        isActive: contact.isActive,
        receivesTaxEmails: ((contact.metadata as Record<string, unknown> | null)?.receivesTaxEmails) !== false
      })),
      providerAccounts: client.providerAccounts.map((account) => ({
        id: account.id,
        providerCode: account.provider.code,
        providerIdentifier: String(((account.metadata as Record<string, unknown> | null)?.providerIdentifier) ?? account.municipalRegistration),
        status: account.status,
        metadata: (account.metadata as Record<string, unknown> | null) ?? {}
      }))
    }));
  }

  async applyCandidate(
    context: { tenantId: string; workspaceId: string },
    payload: ImportClientPayload,
    options?: { metadataOnly?: boolean }
  ) {
    const providerIds = await this.loadProviderIds(payload.providerAccounts.map((item) => item.providerCode));

    return this.prisma.$transaction(async (tx) => {
      let clientId = payload.existingClientId ?? null;

      if (!clientId) {
        if (options?.metadataOnly) {
          throw new Error("METADATA_ONLY_REQUIRES_EXISTING_CLIENT");
        }
        const createdClient = await tx.client.create({
          data: {
            tenantId: context.tenantId,
            workspaceId: context.workspaceId,
            name: payload.name,
            document: payload.primaryDocument,
            documentType: payload.primaryDocumentType as ClientDocumentType,
            status: payload.metadata.subscriptionActive === false ? ClientStatus.INACTIVE : ClientStatus.ACTIVE,
            source: typeof payload.metadata.source === "string" ? payload.metadata.source : "spreadsheet_import",
            importSource:
              typeof payload.metadata.importSource === "string"
                ? payload.metadata.importSource
                : "tools/import-contacts",
            isTest: payload.metadata.isTest === true,
            processingBlocked: payload.metadata.processingBlocked === true,
            processingBlockedReason:
              typeof payload.metadata.processingBlockedReason === "string"
                ? payload.metadata.processingBlockedReason
                : null,
            metadata: payload.metadata as Prisma.InputJsonValue
          }
        });
        clientId = createdClient.id;
      } else {
        await tx.client.update({
          where: { id: clientId },
          data: {
            ...(options?.metadataOnly
              ? {}
              : {
                  name: payload.name,
                  status: payload.metadata.subscriptionActive === false ? ClientStatus.INACTIVE : ClientStatus.ACTIVE
                }),
            source:
              typeof payload.metadata.source === "string"
                ? payload.metadata.source
                : undefined,
            importSource:
              typeof payload.metadata.importSource === "string"
                ? payload.metadata.importSource
                : undefined,
            metadata: payload.metadata as Prisma.InputJsonValue
          }
        });
      }

      if (options?.metadataOnly) {
        return tx.client.findUniqueOrThrow({
          where: { id: clientId },
          include: {
            contacts: true,
            providerAccounts: {
              include: {
                provider: true
              }
            }
          }
        });
      }

      if (payload.email) {
        await tx.clientContact.upsert({
          where: {
            clientId_email: {
              clientId,
              email: payload.email
            }
          },
          update: {
            name: payload.name,
            role: ClientContactRole.FINANCE,
            isPrimary: true,
            isBilling: true,
            isActive: true,
            metadata: {
              receivesTaxEmails: true
            }
          },
          create: {
            clientId,
            email: payload.email,
            name: payload.name,
            role: ClientContactRole.FINANCE,
            isPrimary: true,
            isBilling: true,
            isActive: true,
            metadata: {
              receivesTaxEmails: true
            }
          }
        });
      }

      for (const account of payload.providerAccounts) {
        const providerId = providerIds.get(account.providerCode);
        if (!providerId) {
          continue;
        }

        await tx.clientProviderAccount.upsert({
          where: {
            tenantId_workspaceId_providerId_municipalRegistration: {
              tenantId: context.tenantId,
              workspaceId: context.workspaceId,
              providerId,
              municipalRegistration: account.providerIdentifier
            }
          },
          update: {
            clientId,
            status: ClientProviderAccountStatus.ACTIVE,
            metadata: account.metadata as Prisma.InputJsonValue
          },
          create: {
            tenantId: context.tenantId,
            workspaceId: context.workspaceId,
            clientId,
            providerId,
            municipalRegistration: account.providerIdentifier,
            status: ClientProviderAccountStatus.ACTIVE,
            metadata: account.metadata as Prisma.InputJsonValue
          }
        });
      }

      return tx.client.findUniqueOrThrow({
        where: { id: clientId },
        include: {
          contacts: true,
          providerAccounts: {
            include: {
              provider: true
            }
          }
        }
      });
    });
  }

  private async loadProviderIds(providerCodes: string[]) {
    const providers = await this.prisma.provider.findMany({
      where: {
        code: {
          in: [...new Set(providerCodes)]
        }
      }
    });

    return new Map(providers.map((provider) => [provider.code, provider.id]));
  }
}
