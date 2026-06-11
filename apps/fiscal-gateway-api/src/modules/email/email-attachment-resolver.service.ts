import { Injectable, NotFoundException } from "@nestjs/common";
import {
  EMAIL_ATTACHMENT_INTENTS,
  EMAIL_ATTACHMENT_SOURCE_TYPES,
  EMAIL_ATTACHMENT_STATUSES,
  EmailAttachmentResolutionResult
} from "@fiscal/shared";
import path from "path";
import { PrismaService } from "../prisma/prisma.service";

@Injectable()
export class EmailAttachmentResolver {
  constructor(private readonly prisma: PrismaService) {}

  async resolve(input: {
    consultationId: string;
    tenantId: string;
    workspaceId: string;
    includeAttachments: boolean;
  }): Promise<EmailAttachmentResolutionResult> {
    const consultation = await this.prisma.consultation.findFirst({
      where: {
        id: input.consultationId,
        tenantId: input.tenantId,
        workspaceId: input.workspaceId
      }
    });

    if (!consultation) {
      throw new NotFoundException("Consulta nao encontrada para resolver anexos");
    }

    if (!input.includeAttachments) {
      return { attachments: [] };
    }

    const evidences = await this.prisma.consultationEvidence.findMany({
      where: {
        consultationId: input.consultationId
      },
      orderBy: {
        createdAt: "asc"
      }
    });

    return {
      attachments: evidences.map((evidence) => ({
        consultationEvidenceId: evidence.id,
        sourceType: EMAIL_ATTACHMENT_SOURCE_TYPES.CONSULTATION_EVIDENCE,
        fileName: path.basename(evidence.filePath),
        filePath: evidence.filePath,
        mimeType: evidence.mimeType,
        checksum: evidence.checksum,
        attachIntent: EMAIL_ATTACHMENT_INTENTS.LINK_ONLY,
        attachStatus: EMAIL_ATTACHMENT_STATUSES.LINKED_ONLY,
        metadata: {
          providerAttachmentSupport: "unconfirmed",
          evidenceType: evidence.evidenceType
        }
      }))
    };
  }
}
