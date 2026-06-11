import { readFile } from "fs/promises";
import path from "path";
import { Injectable, NotFoundException } from "@nestjs/common";
import { PrismaService } from "../../modules/prisma/prisma.service";
import { toConsultationResponseDto } from "../../domains/consultations/consultation.mapper";
import { PayloadMaskingService } from "../masking/payload-masking.service";

@Injectable()
export class ConsultationQueryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly payloadMaskingService: PayloadMaskingService
  ) {}

  async getRecordById(id: string, tenantId: string, workspaceId: string) {
    const consultation = await this.prisma.consultation.findFirst({
      where: {
        id,
        tenantId,
        workspaceId
      },
      include: {
        provider: true
      }
    });

    if (!consultation) {
      throw new NotFoundException("Consultation not found");
    }

    return consultation;
  }

  async getById(id: string, tenantId: string, workspaceId: string) {
    const consultation = await this.prisma.consultation.findFirst({
      where: {
        id,
        tenantId,
        workspaceId
      },
      include: {
        provider: true,
        normalizedDebts: {
          orderBy: {
            createdAt: "asc"
          }
        },
        executionEvents: {
          orderBy: {
            createdAt: "asc"
          }
        },
        evidences: {
          orderBy: {
            createdAt: "asc"
          }
        },
        networkTraces: {
          orderBy: {
            createdAt: "asc"
          }
        },
        portalMappings: {
          orderBy: {
            createdAt: "asc"
          }
        },
        replayAttempts: {
          orderBy: {
            createdAt: "asc"
          }
        },
        replayResults: {
          orderBy: {
            createdAt: "asc"
          }
        },
        checkpointStates: {
          orderBy: {
            createdAt: "asc"
          }
        },
        captchaSolverAttempts: {
          orderBy: {
            createdAt: "asc"
          }
        },
        pdfInterceptions: {
          orderBy: {
            createdAt: "asc"
          }
        },
        responseDiffs: {
          orderBy: {
            createdAt: "asc"
          }
        },
        protocolSteps: {
          orderBy: {
            createdAt: "asc"
          }
        }
      }
    });

    if (!consultation) {
      throw new NotFoundException("Consultation not found");
    }

    const response = toConsultationResponseDto(consultation);

    response.networkTraces = response.networkTraces.map((trace) => ({
      ...trace,
      requestHeaders: this.payloadMaskingService.mask(trace.requestHeaders),
      requestBody: this.payloadMaskingService.mask(trace.requestBody),
      responseHeaders: this.payloadMaskingService.mask(trace.responseHeaders),
      metadata: this.payloadMaskingService.mask(trace.metadata)
    }));
    response.portalMappings = response.portalMappings.map((mapping) => ({
      ...mapping,
      forms: this.payloadMaskingService.mask(mapping.forms),
      hiddenFields: this.payloadMaskingService.mask(mapping.hiddenFields),
      cookies: this.payloadMaskingService.mask(mapping.cookies),
      scripts: this.payloadMaskingService.mask(mapping.scripts),
      metadata: this.payloadMaskingService.mask(mapping.metadata)
    }));
    response.replayAttempts = response.replayAttempts.map((attempt) => ({
      ...attempt,
      requestHeaders: this.payloadMaskingService.mask(attempt.requestHeaders),
      requestBody: this.payloadMaskingService.mask(attempt.requestBody),
      metadata: this.payloadMaskingService.mask(attempt.metadata)
    }));
    response.replayResults = response.replayResults.map((result) => ({
      ...result,
      requestHeaders: this.payloadMaskingService.mask(result.requestHeaders),
      requestBody: this.payloadMaskingService.mask(result.requestBody),
      responseHeaders: this.payloadMaskingService.mask(result.responseHeaders),
      metadata: this.payloadMaskingService.mask(result.metadata)
    }));
    response.checkpointStates = response.checkpointStates.map((checkpoint) => ({
      ...checkpoint,
      payload: this.payloadMaskingService.mask(checkpoint.payload)
    }));
    response.captchaSolverAttempts = response.captchaSolverAttempts.map((attempt) => ({
      ...attempt,
      siteKey: this.payloadMaskingService.mask(attempt.siteKey),
      metadata: this.payloadMaskingService.mask(attempt.metadata)
    }));
    response.pdfInterceptions = response.pdfInterceptions.map((interception) => ({
      ...interception,
      requestHeaders: this.payloadMaskingService.mask(interception.requestHeaders),
      requestBody: this.payloadMaskingService.mask(interception.requestBody),
      responseHeaders: this.payloadMaskingService.mask(interception.responseHeaders),
      metadata: this.payloadMaskingService.mask(interception.metadata)
    }));
    response.responseDiffs = response.responseDiffs.map((diff) => ({
      ...diff,
      diffJson: this.payloadMaskingService.mask(diff.diffJson),
      metadata: this.payloadMaskingService.mask(diff.metadata)
    }));
    response.protocolSteps = response.protocolSteps.map((step) => ({
      ...step,
      requestHeaders: this.payloadMaskingService.mask(step.requestHeaders),
      requestBody: this.payloadMaskingService.mask(step.requestBody),
      responseHeaders: this.payloadMaskingService.mask(step.responseHeaders),
      cookies: this.payloadMaskingService.mask(step.cookies),
      metadata: this.payloadMaskingService.mask(step.metadata)
    }));

    return response;
  }

  async getPayloads(id: string, tenantId: string, workspaceId: string) {
    const consultation = await this.getRecordById(id, tenantId, workspaceId);

    const payloads = await this.prisma.rawPayload.findMany({
      where: {
        consultationId: consultation.id
      },
      orderBy: {
        createdAt: "asc"
      }
    });

    return payloads.map((payload) => ({
      id: payload.id,
      payloadType: payload.payloadType,
      checksum: payload.checksum,
      createdAt: payload.createdAt.toISOString(),
      payloadJson: this.payloadMaskingService.mask(
        (payload.payloadJson as Record<string, unknown> | null) ?? {}
      )
      }));
  }

  async getEvidences(id: string, tenantId: string, workspaceId: string) {
    const consultation = await this.getRecordById(id, tenantId, workspaceId);

    const evidences = await this.prisma.consultationEvidence.findMany({
      where: {
        consultationId: consultation.id
      },
      orderBy: {
        createdAt: "asc"
      }
    });

    return evidences.map((evidence) => ({
      id: evidence.id,
      providerCode: evidence.providerCode,
      evidenceType: evidence.evidenceType,
      filePath: path.basename(evidence.filePath),
      checksum: evidence.checksum,
      mimeType: evidence.mimeType,
      metadata: (evidence.metadata as Record<string, unknown> | null) ?? null,
      createdAt: evidence.createdAt.toISOString()
    }));
  }

  async getProtocol(id: string, tenantId: string, workspaceId: string) {
    const response = await this.getById(id, tenantId, workspaceId);
    return {
      consultationId: response.id,
      providerCode: response.providerCode,
      protocolSteps: response.protocolSteps,
      checkpointStates: response.checkpointStates,
      responseDiffs: response.responseDiffs,
      networkTraces: response.networkTraces
    };
  }

  async getCaptcha(id: string, tenantId: string, workspaceId: string) {
    const response = await this.getById(id, tenantId, workspaceId);
    return {
      consultationId: response.id,
      providerCode: response.providerCode,
      attempts: response.captchaSolverAttempts,
      events: response.events.filter((event) => event.type.includes("CAPTCHA")),
      checkpoints: response.checkpointStates.filter((checkpoint) => checkpoint.stage.includes("captcha"))
    };
  }

  async getPdf(id: string, tenantId: string, workspaceId: string) {
    const response = await this.getById(id, tenantId, workspaceId);
    return {
      consultationId: response.id,
      providerCode: response.providerCode,
      pdfInterceptions: response.pdfInterceptions,
      evidences: response.evidences.filter((evidence) => evidence.evidenceType.includes("PDF")),
      checkpoints: response.checkpointStates.filter((checkpoint) => checkpoint.stage.includes("pdf") || checkpoint.stage.includes("download"))
    };
  }

  async getEvidenceContent(
    id: string,
    evidenceId: string,
    tenantId: string,
    workspaceId: string
  ) {
    const consultation = await this.getRecordById(id, tenantId, workspaceId);
    const evidence = await this.prisma.consultationEvidence.findFirst({
      where: {
        id: evidenceId,
        consultationId: consultation.id
      }
    });

    if (!evidence) {
      throw new NotFoundException("Evidence not found");
    }

    const content = await readFile(evidence.filePath);

    return {
      mimeType: evidence.mimeType,
      content
    };
  }
}
