import fs from "node:fs";
import path from "node:path";
import { PrismaClient, ConsultationStatus, EvidenceType } from "@prisma/client";

type JsonRecord = Record<string, unknown>;

type CandidateResult = {
  clientIdMasked: string;
  consultationId: string;
  registrationMasked: string;
  debtsCount: number;
  totalAmount: string;
  pdfEvidenceId: string;
  duamKey: string | null;
  selectedDebtChecked: boolean;
  finalUrlMasked: string | null;
  riskScore: number;
  recommendation: string;
  completedAt: string | null;
  recentFailureCount: number;
};

function loadEnvFile() {
  const envPath = path.resolve(process.cwd(), ".env");
  if (!fs.existsSync(envPath)) {
    return;
  }

  const source = fs.readFileSync(envPath, "utf8");
  for (const rawLine of source.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }

    const separatorIndex = line.indexOf("=");
    if (separatorIndex <= 0) {
      continue;
    }

    const key = line.slice(0, separatorIndex).trim();
    if (!key || process.env[key] !== undefined) {
      continue;
    }

    let value = line.slice(separatorIndex + 1).trim();
    if (
      (value.startsWith("\"") && value.endsWith("\"")) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1).trim();
    }

    process.env[key] = value;
  }
}

function asRecord(value: unknown): JsonRecord {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as JsonRecord) : {};
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function asBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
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

function maskClientId(value: string) {
  if (value.length <= 10) {
    return value;
  }

  return `${value.slice(0, 8)}...${value.slice(-4)}`;
}

function maskUrl(value: string | null) {
  if (!value) {
    return null;
  }

  try {
    const parsed = new URL(value);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    const normalized = value.replace(/\?.*$/, "");
    return normalized.length > 96 ? `${normalized.slice(0, 96)}...` : normalized;
  }
}

function decimalToNumber(value: unknown) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : 0;
}

function money(value: number) {
  return new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency: "BRL"
  }).format(value);
}

function extractMetadataField(metadata: unknown, pathKeys: string[]) {
  let current: unknown = metadata;
  for (const key of pathKeys) {
    const record = asRecord(current);
    current = record[key];
    if (current === undefined) {
      return null;
    }
  }
  return current ?? null;
}

function extractSelectedDebtChecked(...sources: unknown[]) {
  for (const source of sources) {
    const direct = asBoolean(extractMetadataField(source, ["selectedDebt", "checked"]));
    if (direct !== null) {
      return direct;
    }

    const candidates = asArray(extractMetadataField(source, ["selectedDebts"]));
    const anyChecked = candidates.some((entry) => asBoolean(asRecord(entry).checked) === true);
    if (candidates.length > 0) {
      return anyChecked;
    }
  }

  return false;
}

function extractDuamKey(...sources: unknown[]) {
  for (const source of sources) {
    const keys = [
      asString(extractMetadataField(source, ["duamKey"])),
      asString(extractMetadataField(source, ["guia", "duamKey"])),
      asString(extractMetadataField(source, ["guide", "duamKey"]))
    ];
    const match = keys.find((value) => value);
    if (match) {
      return match;
    }
  }
  return null;
}

function extractFinalUrl(...sources: unknown[]) {
  for (const source of sources) {
    const keys = [
      asString(extractMetadataField(source, ["finalUrl"])),
      asString(extractMetadataField(source, ["page", "finalUrl"])),
      asString(extractMetadataField(source, ["emission", "finalUrl"]))
    ];
    const match = keys.find((value) => value);
    if (match) {
      return match;
    }
  }
  return null;
}

function startedOfDay(date: Date) {
  const copy = new Date(date);
  copy.setHours(0, 0, 0, 0);
  return copy;
}

async function main() {
  loadEnvFile();

  const prisma = new PrismaClient();

  try {
    const provider = await prisma.provider.findFirst({
      where: { code: "goiania" },
      select: { id: true }
    });

    if (!provider) {
      throw new Error("GOIANIA_PROVIDER_NOT_FOUND");
    }

    const todayStart = startedOfDay(new Date());

    const accounts = await prisma.clientProviderAccount.findMany({
      where: {
        providerId: provider.id,
        status: "ACTIVE",
        client: {
          status: "ACTIVE",
          isTest: false,
          processingBlocked: false,
          contacts: {
            some: {
              isActive: true,
              email: {
                contains: "@"
              }
            }
          }
        }
      },
      select: {
        id: true,
        providerId: true,
        tenantId: true,
        workspaceId: true,
        municipalRegistration: true,
        client: {
          select: {
            id: true
          }
        }
      }
    });

    const accountByKey = new Map(
      accounts.map((entry) => [
        `${entry.tenantId}:${entry.workspaceId}:${entry.providerId}:${entry.municipalRegistration}`,
        entry
      ])
    );

    const consultations = await prisma.consultation.findMany({
      where: {
        providerId: provider.id,
        status: ConsultationStatus.SUCCESS,
        completedAt: {
          not: null
        },
        normalizedDebts: {
          some: {}
        },
        evidences: {
          some: {
            evidenceType: EvidenceType.PDF_CAPTURED
          }
        }
      },
      orderBy: {
        completedAt: "desc"
      },
      select: {
        id: true,
        tenantId: true,
        workspaceId: true,
        providerId: true,
        municipalRegistration: true,
        completedAt: true,
        metadata: true,
        normalizedDebts: {
          select: {
            totalAmount: true
          }
        },
        evidences: {
          where: {
            evidenceType: {
              in: [EvidenceType.PDF_CAPTURED, EvidenceType.PDF_PREVIEW]
            }
          },
          orderBy: {
            createdAt: "desc"
          },
          select: {
            id: true,
            evidenceType: true,
            metadata: true,
            createdAt: true
          }
        },
        emailDispatches: {
          select: {
            id: true,
            providerMessageId: true,
            metadata: true
          }
        }
      }
    });

    const recentFailures = await prisma.consultation.findMany({
      where: {
        providerId: provider.id,
        completedAt: {
          gte: todayStart
        },
        status: {
          in: [ConsultationStatus.FAILED, ConsultationStatus.TIMEOUT]
        }
      },
      select: {
        municipalRegistration: true,
        status: true,
        id: true
      }
    });

    const recentFailureCountByRegistration = new Map<string, number>();
    for (const failure of recentFailures) {
      recentFailureCountByRegistration.set(
        failure.municipalRegistration,
        (recentFailureCountByRegistration.get(failure.municipalRegistration) ?? 0) + 1
      );
    }

    const results: CandidateResult[] = [];
    const excluded: Array<{ consultationId: string; reason: string }> = [];

    for (const consultation of consultations) {
      const accountKey = `${consultation.tenantId}:${consultation.workspaceId}:${consultation.providerId}:${consultation.municipalRegistration}`;
      const account = accountByKey.get(accountKey);
      if (!account) {
        excluded.push({ consultationId: consultation.id, reason: "NO_ACTIVE_OPERATIONAL_CLIENT_ACCOUNT" });
        continue;
      }

      const pdfEvidence = consultation.evidences.find((entry) => entry.evidenceType === EvidenceType.PDF_CAPTURED);
      if (!pdfEvidence) {
        excluded.push({ consultationId: consultation.id, reason: "PDF_CAPTURED_NOT_FOUND" });
        continue;
      }

      const hasPreview = consultation.evidences.some((entry) => entry.evidenceType === EvidenceType.PDF_PREVIEW);
      if (hasPreview) {
        excluded.push({ consultationId: consultation.id, reason: "HAS_PDF_PREVIEW" });
        continue;
      }

      const selectedDebtChecked = extractSelectedDebtChecked(pdfEvidence.metadata, consultation.metadata);
      const duamKey = extractDuamKey(pdfEvidence.metadata, consultation.metadata);
      const finalUrl = extractFinalUrl(pdfEvidence.metadata, consultation.metadata);
      const finalUrlLower = (finalUrl ?? "").toLowerCase();
      const recentFailureCount = recentFailureCountByRegistration.get(consultation.municipalRegistration) ?? 0;
      const dispatchMetadata = consultation.emailDispatches.map((entry) => asRecord(entry.metadata));
      const hasSemanticFailure = dispatchMetadata.some((metadata) => metadata.pdfSemanticValidation === false);
      const isManualBlocked = dispatchMetadata.some((metadata) => metadata.manualConfirmationBlocked === true);
      const isKnownRejected94 = consultation.id === "b2ae369b-b501-4c82-9fae-cb6c736006dd";
      const isKnownConfirmed95 = consultation.id === "cbc045bd-e4f1-4949-837f-19c72913977d";

      if (isKnownRejected94) {
        excluded.push({ consultationId: consultation.id, reason: "KNOWN_REJECTED_DISPATCH_94" });
        continue;
      }

      if (isKnownConfirmed95) {
        excluded.push({ consultationId: consultation.id, reason: "KNOWN_CONFIRMED_DISPATCH_95" });
        continue;
      }

      if (hasSemanticFailure) {
        excluded.push({ consultationId: consultation.id, reason: "PDF_SEMANTIC_VALIDATION_FALSE" });
        continue;
      }

      if (isManualBlocked) {
        excluded.push({ consultationId: consultation.id, reason: "MANUAL_CONFIRMATION_BLOCKED" });
        continue;
      }

      if (!selectedDebtChecked) {
        excluded.push({ consultationId: consultation.id, reason: "SELECTED_DEBT_NOT_CHECKED" });
        continue;
      }

      if (!duamKey || duamKey.toLowerCase() === "pending") {
        excluded.push({ consultationId: consultation.id, reason: "DUAM_KEY_PENDING" });
        continue;
      }

      if (finalUrlLower.includes("listadebitos")) {
        excluded.push({ consultationId: consultation.id, reason: "FINAL_URL_LISTA_DEBITOS" });
        continue;
      }

      if (recentFailureCount > 0) {
        excluded.push({ consultationId: consultation.id, reason: "RECENT_FAILURE_OR_TIMEOUT_ON_REGISTRATION" });
        continue;
      }

      const debtsCount = consultation.normalizedDebts.length;
      const totalAmount = consultation.normalizedDebts.reduce(
        (accumulator, debt) => accumulator + decimalToNumber(debt.totalAmount),
        0
      );

      let riskScore = 0;
      riskScore += debtsCount === 1 ? 0 : debtsCount <= 4 ? 15 : 40;
      riskScore += consultation.completedAt && consultation.completedAt < todayStart ? 10 : 0;

      const recommendation =
        debtsCount === 1
          ? "USE_EXISTING_CANDIDATE_FIRST"
          : debtsCount <= 4
            ? "USE_WITH_CONTROLLED_REVIEW"
            : "HIGH_RISK_REVIEW_BEFORE_SEND";

      results.push({
        clientIdMasked: maskClientId(account.client.id),
        consultationId: consultation.id,
        registrationMasked: maskRegistration(consultation.municipalRegistration) ?? consultation.municipalRegistration,
        debtsCount,
        totalAmount: money(totalAmount),
        pdfEvidenceId: pdfEvidence.id,
        duamKey,
        selectedDebtChecked,
        finalUrlMasked: maskUrl(finalUrl),
        riskScore,
        recommendation,
        completedAt: consultation.completedAt?.toISOString() ?? null,
        recentFailureCount
      });
    }

    results.sort((left, right) => {
      if (left.riskScore !== right.riskScore) {
        return left.riskScore - right.riskScore;
      }
      return (right.completedAt ?? "").localeCompare(left.completedAt ?? "");
    });

    console.log(JSON.stringify({
      generatedAt: new Date().toISOString(),
      safeCandidateCount: results.length,
      safeCandidates: results,
      excludedCount: excluded.length,
      excluded
    }, null, 2));
  } finally {
    await prisma.$disconnect();
  }
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
