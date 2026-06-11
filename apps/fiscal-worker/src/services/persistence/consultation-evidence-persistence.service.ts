import { createHash } from "crypto";
import { mkdir, writeFile } from "fs/promises";
import path from "path";
import { Injectable } from "@nestjs/common";
import { EvidenceType, Prisma } from "@prisma/client";
import { PrismaService } from "../prisma.service";

@Injectable()
export class ConsultationEvidencePersistenceService {
  private readonly storageRoot = process.env.EVIDENCE_STORAGE_ROOT
    ? path.resolve(process.env.EVIDENCE_STORAGE_ROOT)
    : path.resolve(process.cwd(), "storage", "evidences");

  constructor(private readonly prisma: PrismaService) {}

  async persist(input: {
    consultationId: string;
    providerCode: string;
    evidenceType: EvidenceType;
    fileName: string;
    content: Uint8Array | string;
    mimeType: string;
    metadata?: Record<string, unknown>;
  }) {
    const providerRoot = path.join(this.storageRoot, input.providerCode);
    await mkdir(providerRoot, { recursive: true });

    const extension = path.extname(input.fileName);
    const baseName = path.basename(input.fileName, extension).replace(/[^a-zA-Z0-9-_]/g, "_");
    const fileName = `${Date.now()}-${baseName}${extension}`;
    const absolutePath = path.join(providerRoot, fileName);
    const contentBuffer = typeof input.content === "string"
      ? Buffer.from(input.content, "utf8")
      : Buffer.from(input.content);
    const checksum = createHash("sha256").update(contentBuffer).digest("hex");

    await writeFile(absolutePath, contentBuffer);

    return this.prisma.consultationEvidence.create({
      data: {
        consultationId: input.consultationId,
        providerCode: input.providerCode,
        evidenceType: input.evidenceType,
        filePath: absolutePath,
        checksum,
        mimeType: input.mimeType,
        metadata: (input.metadata ?? {}) as Prisma.InputJsonValue
      }
    });
  }
}
