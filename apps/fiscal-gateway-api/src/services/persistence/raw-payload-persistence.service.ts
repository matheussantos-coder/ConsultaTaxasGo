import { createHash } from "crypto";
import { Injectable } from "@nestjs/common";
import { PayloadType, Prisma } from "@prisma/client";
import { PrismaService } from "../../modules/prisma/prisma.service";

interface PersistRawPayloadInput {
  consultationId: string;
  tenantId: string;
  providerId: string;
  payloadType: PayloadType;
  payloadJson: Record<string, unknown>;
}

@Injectable()
export class RawPayloadPersistenceService {
  constructor(private readonly prisma: PrismaService) {}

  async persist(input: PersistRawPayloadInput) {
    const serializedPayload = JSON.stringify(input.payloadJson);

    return this.prisma.rawPayload.create({
      data: {
        consultationId: input.consultationId,
        tenantId: input.tenantId,
        providerId: input.providerId,
        payloadType: input.payloadType,
        payloadJson: input.payloadJson as Prisma.InputJsonValue,
        checksum: createHash("sha256").update(serializedPayload).digest("hex")
      }
    });
  }
}
