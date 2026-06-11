import { Injectable } from "@nestjs/common";
import { Prisma, SessionStatus } from "@prisma/client";
import { PrismaService } from "../prisma.service";

@Injectable()
export class ProviderSessionsService {
  constructor(private readonly prisma: PrismaService) {}

  async getActiveSession(input: {
    tenantId: string;
    workspaceId: string;
    providerId: string;
  }) {
    return this.prisma.providerSession.findFirst({
      where: {
        tenantId: input.tenantId,
        workspaceId: input.workspaceId,
        providerId: input.providerId,
        status: SessionStatus.ACTIVE,
        OR: [
          { expiresAt: null },
          { expiresAt: { gt: new Date() } }
        ]
      },
      orderBy: {
        updatedAt: "desc"
      }
    });
  }

  async upsertSession(input: {
    tenantId: string;
    workspaceId: string;
    providerId: string;
    sessionKey: string;
    status: SessionStatus;
    metadata?: Record<string, unknown>;
    expiresAt?: Date | null;
  }) {
    const existing = await this.prisma.providerSession.findFirst({
      where: {
        tenantId: input.tenantId,
        workspaceId: input.workspaceId,
        providerId: input.providerId,
        sessionKey: input.sessionKey
      }
    });

    if (existing) {
      return this.prisma.providerSession.update({
        where: {
          id: existing.id
        },
        data: {
          status: input.status,
          metadata: (input.metadata ?? {}) as Prisma.InputJsonValue,
          expiresAt: input.expiresAt ?? null,
          lastUsedAt: new Date(),
          invalidatedAt: null
        }
      });
    }

    return this.prisma.providerSession.create({
      data: {
        tenantId: input.tenantId,
        workspaceId: input.workspaceId,
        providerId: input.providerId,
        sessionKey: input.sessionKey,
        status: input.status,
        metadata: (input.metadata ?? {}) as Prisma.InputJsonValue,
        expiresAt: input.expiresAt ?? null,
        lastUsedAt: new Date()
      }
    });
  }

  async invalidateSession(sessionId: string, metadata?: Record<string, unknown>) {
    return this.prisma.providerSession.update({
      where: {
        id: sessionId
      },
      data: {
        status: SessionStatus.INVALIDATED,
        invalidatedAt: new Date(),
        metadata: (metadata ?? {}) as Prisma.InputJsonValue
      }
    });
  }
}
