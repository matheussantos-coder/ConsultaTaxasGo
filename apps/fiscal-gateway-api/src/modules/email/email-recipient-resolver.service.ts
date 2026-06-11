import { Injectable, NotFoundException } from "@nestjs/common";
import { EmailRecipientResolutionResult } from "@fiscal/shared";
import { PrismaService } from "../prisma/prisma.service";

@Injectable()
export class EmailRecipientResolver {
  constructor(private readonly prisma: PrismaService) {}

  async resolve(clientId: string): Promise<EmailRecipientResolutionResult> {
    const contacts = await this.prisma.clientContact.findMany({
      where: {
        clientId,
        isActive: true
      },
      orderBy: [{ isPrimary: "desc" }, { isBilling: "desc" }, { createdAt: "asc" }]
    });

    const primary = contacts.find((contact) => contact.isPrimary) ??
      contacts.find((contact) => contact.role === "FINANCE") ??
      contacts[0];

    if (!primary) {
      throw new NotFoundException("Cliente nao possui contato ativo para envio");
    }

    return {
      clientId,
      primaryContactId: primary.id,
      toEmails: [primary.email],
      ccEmails: [],
      bccEmails: [],
      metadata: {
        resolvedContactRole: primary.role,
        resolvedContactName: primary.name ?? null
      }
    };
  }
}
