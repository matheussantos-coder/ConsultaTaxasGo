import { unlink } from "fs/promises";
import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { DEFAULT_EVIDENCE_RETENTION_HOURS } from "@fiscal/shared";
import { PrismaService } from "../prisma.service";

@Injectable()
export class EvidenceCleanupService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(EvidenceCleanupService.name);
  private interval: NodeJS.Timeout | undefined;
  private readonly retentionHours = Number(
    process.env.EVIDENCE_RETENTION_HOURS ?? DEFAULT_EVIDENCE_RETENTION_HOURS
  );
  private readonly cleanupEnabled =
    (process.env.EVIDENCE_CLEANUP_ENABLED ?? "false").trim().toLowerCase() === "true";

  constructor(private readonly prisma: PrismaService) {}

  onModuleInit() {
    if (!this.cleanupEnabled) {
      this.logger.warn("Evidence cleanup is disabled; set EVIDENCE_CLEANUP_ENABLED=true to opt in");
      return;
    }

    this.interval = setInterval(() => {
      void this.cleanup().catch((error) => {
        this.logger.error("Evidence cleanup failed", error instanceof Error ? error.stack : String(error));
      });
    }, 60 * 60 * 1000);
  }

  async cleanup() {
    const cutoff = new Date(Date.now() - this.retentionHours * 60 * 60 * 1000);
    const expired = await this.prisma.consultationEvidence.findMany({
      where: {
        createdAt: {
          lt: cutoff
        }
      }
    });

    for (const evidence of expired) {
      try {
        await unlink(evidence.filePath);
      } catch {
        this.logger.warn(`Could not delete evidence file ${evidence.filePath}`);
      }
    }

    if (expired.length) {
      await this.prisma.consultationEvidence.deleteMany({
        where: {
          id: {
            in: expired.map((item) => item.id)
          }
        }
      });
    }
  }

  onModuleDestroy() {
    if (this.interval) {
      clearInterval(this.interval);
    }
  }
}
