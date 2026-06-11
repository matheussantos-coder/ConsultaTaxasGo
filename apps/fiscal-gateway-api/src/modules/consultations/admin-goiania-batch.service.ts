import { randomUUID } from "crypto";
import { Injectable } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { ConsultationExecutionService } from "../../services/execution/consultation-execution.service";
import { CreateGoianiaBatchConsultationDto } from "../../domains/consultations/dto/create-goiania-batch-consultation.dto";

const OPERATIONAL_TENANT_ID = "11111111-1111-1111-1111-111111111111";
const OPERATIONAL_WORKSPACE_ID = "22222222-2222-2222-2222-222222222222";
const OPERATIONAL_TENANT_SLUG = "foundation-tenant";
const OPERATIONAL_WORKSPACE_SLUG = "core-platform";

@Injectable()
export class AdminGoianiaBatchService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly consultationExecutionService: ConsultationExecutionService
  ) {}

  async createBatch(input: CreateGoianiaBatchConsultationDto) {
    await this.ensureOperationalContext();

    const registrations = [...new Set(
      input.registrations
        .map((value) => String(value || "").replace(/\D/g, ""))
        .filter(Boolean)
    )];
    const batchId = `goiania-batch-${randomUUID()}`;
    const createdAt = new Date().toISOString();
    const delayMs = Math.max(0, Number(input.delayMs ?? 0));
    const totalRegistrations = registrations.length;
    const results: Array<Record<string, unknown>> = [];

    for (let index = 0; index < registrations.length; index += 1) {
      const municipalRegistration = registrations[index];
      const correlationId = `${batchId}-${index + 1}`;
      const metadata = {
        goianiaFlowMode: "portaltributos",
        allowFinalEmission: true,
        allowRealPdfCapture: true,
        safeReconMode: false,
        safePdfMode: false,
        goianiaDueDateMode: "real_execution",
        allowLocalDueDateFallback: false,
        batchId,
        batchLabel: input.label ?? null,
        batchSequence: index + 1,
        batchSize: totalRegistrations,
        batchDelayMs: delayMs,
        requestedBy: "admin-goiania-batch-api",
        ...((input.metadata ?? {}) as Record<string, unknown>)
      };

      try {
        const consultation = await this.consultationExecutionService.create(
          {
            providerCode: "goiania",
            municipalRegistration,
            metadata
          },
          {
            correlationId,
            tenantId: OPERATIONAL_TENANT_ID,
            workspaceId: OPERATIONAL_WORKSPACE_ID
          }
        );

        results.push({
          municipalRegistration,
          consultationId: consultation.id,
          status: consultation.status,
          correlationId,
          accepted: true
        });
      } catch (error) {
        results.push({
          municipalRegistration,
          accepted: false,
          correlationId,
          error: error instanceof Error ? error.message : String(error)
        });
      }
    }

    return {
      batchId,
      providerCode: "goiania",
      tenantId: OPERATIONAL_TENANT_ID,
      workspaceId: OPERATIONAL_WORKSPACE_ID,
      createdAt,
      totalRegistrations,
      acceptedCount: results.filter((item) => item.accepted === true).length,
      rejectedCount: results.filter((item) => item.accepted === false).length,
      results
    };
  }

  async getBatch(batchId: string) {
    const provider = await this.ensureOperationalContext();

    const consultations = await this.prisma.consultation.findMany({
      where: {
        tenantId: OPERATIONAL_TENANT_ID,
        workspaceId: OPERATIONAL_WORKSPACE_ID,
        providerId: provider.id
      },
      include: {
        normalizedDebts: {
          orderBy: {
            createdAt: "asc"
          }
        },
        evidences: {
          orderBy: {
            createdAt: "asc"
          }
        },
        rawPayloads: {
          orderBy: {
            createdAt: "asc"
          }
        },
        protocolSteps: {
          orderBy: {
            sequence: "asc"
          }
        }
      },
      orderBy: {
        createdAt: "desc"
      },
      take: 200
    });

    const filtered = consultations.filter((consultation) => {
      const metadata =
        consultation.metadata && typeof consultation.metadata === "object"
          ? (consultation.metadata as Record<string, unknown>)
          : {};
      return metadata.batchId === batchId;
    });

    const summarized = filtered.map((consultation) => {
      const metadata =
        consultation.metadata && typeof consultation.metadata === "object"
          ? (consultation.metadata as Record<string, unknown>)
          : {};
      return {
        consultationId: consultation.id,
        municipalRegistration: consultation.municipalRegistration,
        status: consultation.status,
        retryCount: consultation.retryCount,
        errorMessage: consultation.errorMessage,
        createdAt: consultation.createdAt.toISOString(),
        completedAt: consultation.completedAt?.toISOString() ?? null,
        failedAt: consultation.failedAt?.toISOString() ?? null,
        debtCount: consultation.normalizedDebts.length,
        evidenceCount: consultation.evidences.length,
        rawPayloadCount: consultation.rawPayloads.length,
        protocolStepCount: consultation.protocolSteps.length,
        duamKey: typeof metadata.duamKey === "string" ? metadata.duamKey : null,
        operationalFingerprintHash:
          typeof metadata.operationalFingerprintHash === "string"
            ? metadata.operationalFingerprintHash
            : null
      };
    });

    const terminalCount = summarized.filter((item) =>
      ["SUCCESS", "PARTIAL_SUCCESS", "FAILED", "TIMEOUT", "BLOCKED"].includes(String(item.status))
    ).length;

    return {
      batchId,
      providerCode: "goiania",
      tenantId: OPERATIONAL_TENANT_ID,
      workspaceId: OPERATIONAL_WORKSPACE_ID,
      totalConsultations: summarized.length,
      terminalCount,
      pendingCount: Math.max(0, summarized.length - terminalCount),
      consultations: summarized
    };
  }

  private async ensureOperationalContext() {
    await this.prisma.tenant.upsert({
      where: { id: OPERATIONAL_TENANT_ID },
      update: {
        slug: OPERATIONAL_TENANT_SLUG,
        name: "Foundation Tenant"
      },
      create: {
        id: OPERATIONAL_TENANT_ID,
        slug: OPERATIONAL_TENANT_SLUG,
        name: "Foundation Tenant"
      }
    });

    await this.prisma.workspace.upsert({
      where: { id: OPERATIONAL_WORKSPACE_ID },
      update: {
        tenantId: OPERATIONAL_TENANT_ID,
        slug: OPERATIONAL_WORKSPACE_SLUG,
        name: "Core Platform",
        status: "ACTIVE"
      },
      create: {
        id: OPERATIONAL_WORKSPACE_ID,
        tenantId: OPERATIONAL_TENANT_ID,
        slug: OPERATIONAL_WORKSPACE_SLUG,
        name: "Core Platform",
        status: "ACTIVE"
      }
    });

    return this.prisma.provider.upsert({
      where: { code: "goiania" },
      update: {
        name: "Prefeitura de Goiania",
        status: "ACTIVE"
      },
      create: {
        code: "goiania",
        name: "Prefeitura de Goiania",
        status: "ACTIVE"
      }
    });
  }
}
