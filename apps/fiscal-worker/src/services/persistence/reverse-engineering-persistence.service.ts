import { Injectable } from "@nestjs/common";
import {
  CheckpointStatus,
  PdfInterceptionStatus,
  Prisma,
  ProtocolStepKind,
  ReplayStatus,
  ResponseDiffStatus,
  TraceType
} from "@prisma/client";
import { PrismaService } from "../prisma.service";

@Injectable()
export class ReverseEngineeringPersistenceService {
  constructor(private readonly prisma: PrismaService) {}

  async createNetworkTrace(input: {
    consultationId: string;
    providerCode: string;
    traceType: TraceType;
    requestUrl: string;
    requestMethod: string;
    requestHeaders?: Record<string, unknown> | null;
    requestBody?: Record<string, unknown> | null;
    responseStatus?: number | null;
    responseHeaders?: Record<string, unknown> | null;
    responseBodyPreview?: string | null;
    metadata?: Record<string, unknown>;
  }) {
    return this.prisma.networkTrace.create({
      data: {
        consultationId: input.consultationId,
        providerCode: input.providerCode,
        traceType: input.traceType,
        requestUrl: sanitizeText(input.requestUrl),
        requestMethod: sanitizeText(input.requestMethod),
        requestHeaders: sanitizeJson(input.requestHeaders ?? null),
        requestBody: sanitizeJson(input.requestBody ?? null),
        responseStatus: input.responseStatus ?? null,
        responseHeaders: sanitizeJson(input.responseHeaders ?? null),
        responseBodyPreview: sanitizeNullableText(input.responseBodyPreview ?? null),
        metadata: sanitizeJson(input.metadata ?? null)
      }
    });
  }

  async createPortalMapping(input: {
    consultationId: string;
    providerCode: string;
    routeUrl: string;
    pageTitle?: string | null;
    mappingStage: string;
    forms?: Record<string, unknown> | null;
    hiddenFields?: Record<string, unknown> | null;
    cookies?: Record<string, unknown> | null;
    scripts?: Record<string, unknown> | null;
    metadata?: Record<string, unknown>;
  }) {
    return this.prisma.portalMapping.create({
      data: {
        consultationId: input.consultationId,
        providerCode: input.providerCode,
        routeUrl: sanitizeText(input.routeUrl),
        pageTitle: sanitizeNullableText(input.pageTitle ?? null),
        mappingStage: sanitizeText(input.mappingStage),
        forms: sanitizeJson(input.forms ?? null),
        hiddenFields: sanitizeJson(input.hiddenFields ?? null),
        cookies: sanitizeJson(input.cookies ?? null),
        scripts: sanitizeJson(input.scripts ?? null),
        metadata: sanitizeJson(input.metadata ?? null)
      }
    });
  }

  async createReplayAttempt(input: {
    consultationId: string;
    providerCode: string;
    traceId?: string | null;
    requestUrl: string;
    requestMethod: string;
    requestHeaders?: Record<string, unknown> | null;
    requestBody?: Record<string, unknown> | null;
    responseStatus?: number | null;
    responseBodyPreview?: string | null;
    status: ReplayStatus;
    metadata?: Record<string, unknown>;
  }) {
    return this.prisma.replayAttempt.create({
      data: {
        consultationId: input.consultationId,
        providerCode: input.providerCode,
        traceId: sanitizeNullableText(input.traceId ?? null),
        requestUrl: sanitizeText(input.requestUrl),
        requestMethod: sanitizeText(input.requestMethod),
        requestHeaders: sanitizeJson(input.requestHeaders ?? null),
        requestBody: sanitizeJson(input.requestBody ?? null),
        responseStatus: input.responseStatus ?? null,
        responseBodyPreview: sanitizeNullableText(input.responseBodyPreview ?? null),
        status: input.status,
        metadata: sanitizeJson(input.metadata ?? null)
      }
    });
  }

  async createReplayResult(input: {
    consultationId: string;
    providerCode: string;
    replayAttemptId?: string | null;
    requestUrl: string;
    requestMethod: string;
    requestHeaders?: Record<string, unknown> | null;
    requestBody?: Record<string, unknown> | null;
    responseStatus?: number | null;
    responseHeaders?: Record<string, unknown> | null;
    responseBodyPreview?: string | null;
    durationMs?: number | null;
    status: ReplayStatus;
    metadata?: Record<string, unknown>;
  }) {
    return this.prisma.replayResult.create({
      data: {
        consultationId: input.consultationId,
        providerCode: input.providerCode,
        replayAttemptId: sanitizeNullableText(input.replayAttemptId ?? null),
        requestUrl: sanitizeText(input.requestUrl),
        requestMethod: sanitizeText(input.requestMethod),
        requestHeaders: sanitizeJson(input.requestHeaders ?? null),
        requestBody: sanitizeJson(input.requestBody ?? null),
        responseStatus: input.responseStatus ?? null,
        responseHeaders: sanitizeJson(input.responseHeaders ?? null),
        responseBodyPreview: sanitizeNullableText(input.responseBodyPreview ?? null),
        durationMs: input.durationMs ?? null,
        status: input.status,
        metadata: sanitizeJson(input.metadata ?? null)
      }
    });
  }

  async upsertCheckpointState(input: {
    consultationId: string;
    providerCode: string;
    checkpointKey: string;
    stage: string;
    status: CheckpointStatus;
    payload?: Record<string, unknown>;
  }) {
    return this.prisma.checkpointState.upsert({
      where: {
        consultationId_checkpointKey: {
          consultationId: input.consultationId,
          checkpointKey: input.checkpointKey
        }
      },
      create: {
        consultationId: input.consultationId,
        providerCode: input.providerCode,
        checkpointKey: input.checkpointKey,
        stage: input.stage,
        status: input.status,
        payload: sanitizeJson(input.payload ?? null),
        releasedAt: input.status === CheckpointStatus.RELEASED ? new Date() : null
      },
      update: {
        stage: input.stage,
        status: input.status,
        payload: sanitizeJson(input.payload ?? null),
        releasedAt: input.status === CheckpointStatus.RELEASED ? new Date() : null
      }
    });
  }

  async createPdfInterception(input: {
    consultationId: string;
    providerCode: string;
    requestUrl: string;
    requestMethod: string;
    responseStatus?: number | null;
    contentType?: string | null;
    contentLength?: number | null;
    fileName?: string | null;
    finalUrl?: string | null;
    status: PdfInterceptionStatus;
    requestHeaders?: Record<string, unknown> | null;
    responseHeaders?: Record<string, unknown> | null;
    requestBody?: Record<string, unknown> | null;
    metadata?: Record<string, unknown>;
  }) {
    return this.prisma.pdfInterception.create({
      data: {
        consultationId: input.consultationId,
        providerCode: input.providerCode,
        requestUrl: sanitizeText(input.requestUrl),
        requestMethod: sanitizeText(input.requestMethod),
        responseStatus: input.responseStatus ?? null,
        contentType: sanitizeNullableText(input.contentType ?? null),
        contentLength: input.contentLength ?? null,
        fileName: sanitizeNullableText(input.fileName ?? null),
        finalUrl: sanitizeNullableText(input.finalUrl ?? null),
        status: input.status,
        requestHeaders: sanitizeJson(input.requestHeaders ?? null),
        responseHeaders: sanitizeJson(input.responseHeaders ?? null),
        requestBody: sanitizeJson(input.requestBody ?? null),
        metadata: sanitizeJson(input.metadata ?? null)
      }
    });
  }

  async createResponseDiff(input: {
    consultationId: string;
    providerCode: string;
    diffKey: string;
    leftSource: string;
    rightSource: string;
    status: ResponseDiffStatus;
    summary?: string | null;
    diffJson?: Record<string, unknown> | null;
    metadata?: Record<string, unknown>;
  }) {
    return this.prisma.responseDiff.create({
      data: {
        consultationId: input.consultationId,
        providerCode: input.providerCode,
        diffKey: sanitizeText(input.diffKey),
        leftSource: sanitizeText(input.leftSource),
        rightSource: sanitizeText(input.rightSource),
        status: input.status,
        summary: sanitizeNullableText(input.summary ?? null),
        diffJson: sanitizeJson(input.diffJson ?? null),
        metadata: sanitizeJson(input.metadata ?? null)
      }
    });
  }

  async createProtocolStep(input: {
    consultationId: string;
    providerCode: string;
    stepKey: string;
    stepKind: ProtocolStepKind;
    sequence: number;
    requestUrl?: string | null;
    requestMethod?: string | null;
    requestHeaders?: Record<string, unknown> | null;
    requestBody?: Record<string, unknown> | null;
    responseStatus?: number | null;
    responseHeaders?: Record<string, unknown> | null;
    responseBodyPreview?: string | null;
    cookies?: Record<string, unknown> | null;
    metadata?: Record<string, unknown>;
  }) {
    return this.prisma.protocolStep.create({
      data: {
        consultationId: input.consultationId,
        providerCode: input.providerCode,
        stepKey: sanitizeText(input.stepKey),
        stepKind: input.stepKind,
        sequence: input.sequence,
        requestUrl: sanitizeNullableText(input.requestUrl ?? null),
        requestMethod: sanitizeNullableText(input.requestMethod ?? null),
        requestHeaders: sanitizeJson(input.requestHeaders ?? null),
        requestBody: sanitizeJson(input.requestBody ?? null),
        responseStatus: input.responseStatus ?? null,
        responseHeaders: sanitizeJson(input.responseHeaders ?? null),
        responseBodyPreview: sanitizeNullableText(input.responseBodyPreview ?? null),
        cookies: sanitizeJson(input.cookies ?? null),
        metadata: sanitizeJson(input.metadata ?? null)
      }
    });
  }
}

function sanitizeJson(
  value: Prisma.InputJsonValue | Record<string, unknown> | null
): Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput {
  if (value == null) {
    return null as unknown as Prisma.NullableJsonNullValueInput;
  }

  return sanitizeUnknown(value) as Prisma.InputJsonValue;
}

function sanitizeUnknown(value: unknown): unknown {
  if (value == null) {
    return value;
  }

  if (typeof value === "string") {
    return sanitizeText(value);
  }

  if (typeof value === "number" || typeof value === "boolean") {
    return value;
  }

  if (Array.isArray(value)) {
    return value.map((entry) => sanitizeUnknown(entry));
  }

  if (typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, sanitizeUnknown(entry)])
    );
  }

  return String(value);
}

function sanitizeNullableText(value: string | null) {
  if (value == null) {
    return null;
  }

  return sanitizeText(value);
}

function sanitizeText(value: string) {
  return value.split("\0").join("");
}
