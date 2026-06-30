import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { Queue } from "bullmq";
import IORedis from "ioredis";
import { PrismaClient } from "@prisma/client";
import { CONSULTATION_DLQ_QUEUE } from "@fiscal/shared";

type ReasonBucket =
  | "captcha"
  | "timeout"
  | "provider_error"
  | "invalid_input"
  | "blocked_client"
  | "missing_provider"
  | "unknown";

interface ClassifiedItem {
  consultationId: string | null;
  providerCode: string | null;
  municipalRegistrationMasked: string | null;
  retryCount: number | null;
  queueReason: string | null;
  consultationStatus: string | null;
  consultationDlqReason: string | null;
  consultationErrorMessage: string | null;
  bucket: ReasonBucket;
}

function asRecord(value: unknown) {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function maskRegistration(value: string | null | undefined) {
  if (!value) {
    return null;
  }
  const digits = value.replace(/\D/g, "");
  if (digits.length <= 4) {
    return digits;
  }
  return `${digits.slice(0, 2)}***${digits.slice(-2)}`;
}

function classifyReason(input: {
  queueReason: string | null;
  consultationDlqReason: string | null;
  consultationErrorMessage: string | null;
}): ReasonBucket {
  const text = [input.queueReason, input.consultationDlqReason, input.consultationErrorMessage]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();

  if (!text) {
    return "unknown";
  }
  if (text.includes("captcha")) {
    return "captcha";
  }
  if (text.includes("timeout")) {
    return "timeout";
  }
  if (text.includes("blocked") || text.includes("bloque")) {
    return "blocked_client";
  }
  if (text.includes("missing provider") || text.includes("provider nao encontrado")) {
    return "missing_provider";
  }
  if (text.includes("provider") || text.includes("portal") || text.includes("locaweb")) {
    return "provider_error";
  }
  if (text.includes("validation") || text.includes("inval") || text.includes("missing document")) {
    return "invalid_input";
  }
  return "unknown";
}

async function main() {
  const redisUrl = process.env.REDIS_URL ?? "redis://localhost:6379";
  const connection = new IORedis(redisUrl, { maxRetriesPerRequest: null });
  const queue = new Queue(CONSULTATION_DLQ_QUEUE, { connection });
  const prisma = new PrismaClient();

  try {
    const jobs = await queue.getJobs(["waiting"], 0, 999);
    const items: ClassifiedItem[] = [];

    for (const job of jobs) {
      const payload = asRecord(job.data);
      const consultationId =
        typeof payload.consultationId === "string" && payload.consultationId.trim()
          ? payload.consultationId
          : null;
      const consultation = consultationId
        ? await prisma.consultation.findUnique({
            where: { id: consultationId },
            select: {
              status: true,
              dlqReason: true,
              errorMessage: true,
              municipalRegistration: true,
              provider: {
                select: {
                  code: true
                }
              }
            }
          })
        : null;

      const queueReason =
        typeof payload.reason === "string" && payload.reason.trim() ? payload.reason.trim() : null;
      const consultationDlqReason = consultation?.dlqReason ?? null;
      const consultationErrorMessage = consultation?.errorMessage ?? null;

      items.push({
        consultationId,
        providerCode: consultation?.provider.code ?? (typeof payload.providerCode === "string" ? payload.providerCode : null),
        municipalRegistrationMasked: maskRegistration(
          consultation?.municipalRegistration ?? (typeof payload.municipalRegistration === "string" ? payload.municipalRegistration : null)
        ),
        retryCount: typeof payload.retryCount === "number" ? payload.retryCount : null,
        queueReason,
        consultationStatus: consultation?.status ?? null,
        consultationDlqReason,
        consultationErrorMessage,
        bucket: classifyReason({
          queueReason,
          consultationDlqReason,
          consultationErrorMessage
        })
      });
    }

    const totalsByBucket = items.reduce<Record<string, number>>((acc, item) => {
      acc[item.bucket] = (acc[item.bucket] ?? 0) + 1;
      return acc;
    }, {});

    const discardableBuckets = new Set<ReasonBucket>(["blocked_client", "invalid_input", "missing_provider"]);
    const reprocessableBuckets = new Set<ReasonBucket>(["captcha", "timeout"]);
    const providerFixBuckets = new Set<ReasonBucket>(["provider_error"]);

    const summary = {
      generatedAt: new Date().toISOString(),
      queueName: CONSULTATION_DLQ_QUEUE,
      total: items.length,
      buckets: totalsByBucket,
      discardable: items.filter((item) => discardableBuckets.has(item.bucket)).length,
      reprocessable: items.filter((item) => reprocessableBuckets.has(item.bucket)).length,
      providerFixRequired: items.filter((item) => providerFixBuckets.has(item.bucket)).length,
      riskOperational:
        items.some((item) => item.bucket === "provider_error" || item.bucket === "unknown")
          ? "medium"
          : "low",
      examples: items.slice(0, 15),
      items
    };

    const outDir = path.resolve(process.cwd(), "docs", "release");
    await mkdir(outDir, { recursive: true });
    const outPath = path.join(outDir, "CONSULTATIONS_DLQ_AUDIT.json");
    await writeFile(outPath, `${JSON.stringify(summary, null, 2)}\n`, "utf8");

    console.log(JSON.stringify({ outPath, total: summary.total, buckets: summary.buckets }, null, 2));
  } finally {
    await queue.close();
    await connection.quit();
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
