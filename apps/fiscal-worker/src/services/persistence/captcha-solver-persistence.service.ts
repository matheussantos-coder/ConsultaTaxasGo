import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../prisma.service";

@Injectable()
export class CaptchaSolverPersistenceService {
  constructor(private readonly prisma: PrismaService) {}

  async createAttempt(input: {
    consultationId: string;
    providerId: string;
    siteKey: string;
    solverProvider: string;
    requestId?: string | null;
    captchaType: string;
    tokenReceived: boolean;
    success: boolean;
    failureReason?: string | null;
    latencyMs?: number | null;
    cost?: number | null;
    metadata?: Record<string, unknown>;
  }) {
    return this.prisma.captchaSolverAttempt.create({
      data: {
        consultationId: input.consultationId,
        providerId: input.providerId,
        siteKey: input.siteKey,
        solverProvider: input.solverProvider,
        requestId: input.requestId ?? null,
        captchaType: input.captchaType,
        tokenReceived: input.tokenReceived,
        success: input.success,
        failureReason: input.failureReason ?? null,
        latencyMs: input.latencyMs ?? null,
        cost: input.cost ?? null,
        metadata: (input.metadata ?? null) as Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput
      }
    });
  }
}
