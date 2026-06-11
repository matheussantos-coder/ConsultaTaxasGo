import { randomUUID } from "crypto";
import { Inject, Injectable } from "@nestjs/common";
import {
  CheckpointStatus,
  ConsultationStatus,
  EvidenceType,
  ExecutionEventLevel,
  ExecutionEventType,
  Prisma,
  PdfInterceptionStatus,
  ProtocolStepKind,
  ReplayStatus,
  ResponseDiffStatus,
  SessionStatus,
  TraceType
} from "@prisma/client";
import {
  CHECKPOINT_STATUSES,
  CONSULTATION_EVIDENCE_TYPES,
  EXECUTION_EVENT_TYPES,
  NETWORK_TRACE_TYPES,
  PDF_INTERCEPTION_STATUSES,
  PROTOCOL_STEP_KINDS,
  PROVIDER_RUNTIME_TOKEN,
  ProviderExecutionContext,
  ProviderRuntimeBridge,
  ProviderRuntimeCaptchaSolverAttemptInput,
  ProviderRuntimeCheckpointInput,
  ProviderRuntimeEvidenceInput,
  ProviderRuntimeEventInput,
  ProviderRuntimePdfInterceptionInput,
  ProviderRuntimePortalMappingInput,
  ProviderRuntimeReplayAttemptInput,
  ProviderRuntimeReplayResultInput,
  ProviderRuntimeProtocolStepInput,
  ProviderRuntimeStatusUpdateInput,
  ProviderRuntimeResponseDiffInput,
  ProviderRuntimeTraceInput,
  RESPONSE_DIFF_STATUSES,
  ProviderSessionUpsertInput
} from "@fiscal/shared";
import { ConsultationEvidencePersistenceService } from "../persistence/consultation-evidence-persistence.service";
import { ProviderSessionsService } from "../persistence/provider-sessions.service";
import { ReverseEngineeringPersistenceService } from "../persistence/reverse-engineering-persistence.service";
import { ExecutionEventsService } from "../execution-events.service";
import { DistributedLockService } from "../locking/distributed-lock.service";
import { WorkerIdentityService } from "../worker-identity.service";
import { CaptchaSolverPersistenceService } from "../persistence/captcha-solver-persistence.service";
import { PrismaService } from "../prisma.service";

@Injectable()
export class WorkerProviderRuntimeService implements ProviderRuntimeBridge {
  constructor(
    private readonly executionEvents: ExecutionEventsService,
    private readonly prisma: PrismaService,
    private readonly evidencePersistence: ConsultationEvidencePersistenceService,
    private readonly providerSessions: ProviderSessionsService,
    private readonly reverseEngineeringPersistence: ReverseEngineeringPersistenceService,
    private readonly captchaSolverPersistence: CaptchaSolverPersistenceService,
    private readonly distributedLockService: DistributedLockService,
    private readonly workerIdentity: WorkerIdentityService
  ) {}

  async emitEvent(context: ProviderExecutionContext, input: ProviderRuntimeEventInput) {
    await this.executionEvents.create({
      consultationId: context.consultationId,
      correlationId: context.correlationId,
      tenantId: context.tenantId,
      workspaceId: context.workspaceId,
      providerId: context.providerId,
      type: input.type as ExecutionEventType,
      level: input.level as ExecutionEventLevel,
      message: input.message,
      metadata: {
        providerCode: context.providerCode,
        municipalRegistration: context.municipalRegistration,
        workerId: this.workerIdentity.workerId,
        retryCount: context.retryCount,
        ...(input.metadata ?? {})
      }
    });
  }

  async persistEvidence(context: ProviderExecutionContext, input: ProviderRuntimeEvidenceInput) {
    const persisted = await this.evidencePersistence.persist({
      consultationId: context.consultationId,
      providerCode: context.providerCode,
      evidenceType: input.evidenceType as EvidenceType,
      fileName: input.fileName,
      content: input.content,
      mimeType: input.mimeType,
      metadata: {
        consultationId: context.consultationId,
        correlationId: context.correlationId,
        ...input.metadata
      }
    });

    await this.emitEvent(context, {
      type: input.evidenceType.startsWith("HTML_")
        ? "HTML_CAPTURED"
        : "SCREENSHOT_CAPTURED",
      level: "INFO",
      message: "Provider evidence persisted",
      metadata: {
        evidenceId: persisted.id,
        evidenceType: input.evidenceType,
        filePath: persisted.filePath
      }
    });

    return {
      id: persisted.id,
      consultationId: persisted.consultationId,
      providerCode: persisted.providerCode,
      evidenceType: persisted.evidenceType as keyof typeof CONSULTATION_EVIDENCE_TYPES,
      filePath: persisted.filePath,
      checksum: persisted.checksum,
      mimeType: persisted.mimeType,
      metadata: (persisted.metadata as Record<string, unknown> | null) ?? null,
      createdAt: persisted.createdAt.toISOString()
    };
  }

  async getActiveSession(context: ProviderExecutionContext) {
    const session = await this.providerSessions.getActiveSession({
      tenantId: context.tenantId,
      workspaceId: context.workspaceId,
      providerId: context.providerId
    });

    if (!session) {
      return null;
    }

    return {
      id: session.id,
      providerCode: context.providerCode,
      sessionStatus: session.status,
      sessionKey: session.sessionKey,
      metadata: (session.metadata as Record<string, unknown> | null) ?? null,
      expiresAt: session.expiresAt?.toISOString() ?? null,
      lastUsedAt: session.lastUsedAt?.toISOString() ?? null,
      invalidatedAt: session.invalidatedAt?.toISOString() ?? null,
      createdAt: session.createdAt.toISOString(),
      updatedAt: session.updatedAt.toISOString()
    };
  }

  async upsertSession(context: ProviderExecutionContext, input: ProviderSessionUpsertInput) {
    const session = await this.providerSessions.upsertSession({
      tenantId: context.tenantId,
      workspaceId: context.workspaceId,
      providerId: context.providerId,
      sessionKey: input.sessionKey,
      status: input.status as SessionStatus,
      metadata: input.metadata,
      expiresAt: input.expiresAt ? new Date(input.expiresAt) : null
    });

    await this.emitEvent(context, {
      type: session.createdAt.getTime() === session.updatedAt.getTime()
        ? "SESSION_CREATED"
        : "SESSION_REUSED",
      level: "INFO",
      message: "Provider session persisted",
      metadata: {
        sessionId: session.id,
        sessionStatus: session.status
      }
    });

    return {
      id: session.id,
      providerCode: context.providerCode,
      sessionStatus: session.status,
      sessionKey: session.sessionKey,
      metadata: (session.metadata as Record<string, unknown> | null) ?? null,
      expiresAt: session.expiresAt?.toISOString() ?? null,
      lastUsedAt: session.lastUsedAt?.toISOString() ?? null,
      invalidatedAt: session.invalidatedAt?.toISOString() ?? null,
      createdAt: session.createdAt.toISOString(),
      updatedAt: session.updatedAt.toISOString()
    };
  }

  async persistNetworkTrace(context: ProviderExecutionContext, input: ProviderRuntimeTraceInput) {
    const trace = await this.reverseEngineeringPersistence.createNetworkTrace({
      consultationId: context.consultationId,
      providerCode: context.providerCode,
      traceType: input.traceType as TraceType,
      requestUrl: input.requestUrl,
      requestMethod: input.requestMethod,
      requestHeaders: input.requestHeaders ?? null,
      requestBody: input.requestBody ?? null,
      responseStatus: input.responseStatus ?? null,
      responseHeaders: input.responseHeaders ?? null,
      responseBodyPreview: input.responseBodyPreview ?? null,
      metadata: input.metadata
    });

    await this.emitEvent(context, {
      type: EXECUTION_EVENT_TYPES.NETWORK_TRACE_CAPTURED,
      level: "INFO",
      message: "Network trace captured",
      metadata: {
        traceId: trace.id,
        traceType: trace.traceType,
        requestUrl: trace.requestUrl,
        responseStatus: trace.responseStatus
      }
    });

    return {
      id: trace.id,
      consultationId: trace.consultationId,
      providerCode: trace.providerCode,
      traceType: trace.traceType as keyof typeof NETWORK_TRACE_TYPES,
      requestUrl: trace.requestUrl,
      requestMethod: trace.requestMethod,
      requestHeaders: (trace.requestHeaders as Record<string, unknown> | null) ?? null,
      requestBody: (trace.requestBody as Record<string, unknown> | null) ?? null,
      responseStatus: trace.responseStatus,
      responseHeaders: (trace.responseHeaders as Record<string, unknown> | null) ?? null,
      responseBodyPreview: trace.responseBodyPreview,
      metadata: (trace.metadata as Record<string, unknown> | null) ?? null,
      createdAt: trace.createdAt.toISOString()
    };
  }

  async persistPortalMapping(context: ProviderExecutionContext, input: ProviderRuntimePortalMappingInput) {
    const mapping = await this.reverseEngineeringPersistence.createPortalMapping({
      consultationId: context.consultationId,
      providerCode: context.providerCode,
      routeUrl: input.routeUrl,
      pageTitle: input.pageTitle ?? null,
      mappingStage: input.mappingStage,
      forms: input.forms ?? null,
      hiddenFields: input.hiddenFields ?? null,
      cookies: input.cookies ?? null,
      scripts: input.scripts ?? null,
      metadata: input.metadata
    });

    await this.emitEvent(context, {
      type: EXECUTION_EVENT_TYPES.PORTAL_MAPPING_UPDATED,
      level: "INFO",
      message: "Portal mapping persisted",
      metadata: {
        mappingId: mapping.id,
        mappingStage: mapping.mappingStage,
        routeUrl: mapping.routeUrl
      }
    });

    return {
      id: mapping.id,
      consultationId: mapping.consultationId,
      providerCode: mapping.providerCode,
      routeUrl: mapping.routeUrl,
      pageTitle: mapping.pageTitle,
      mappingStage: mapping.mappingStage,
      forms: (mapping.forms as Record<string, unknown> | null) ?? null,
      hiddenFields: (mapping.hiddenFields as Record<string, unknown> | null) ?? null,
      cookies: (mapping.cookies as Record<string, unknown> | null) ?? null,
      scripts: (mapping.scripts as Record<string, unknown> | null) ?? null,
      metadata: (mapping.metadata as Record<string, unknown> | null) ?? null,
      createdAt: mapping.createdAt.toISOString()
    };
  }

  async persistReplayAttempt(context: ProviderExecutionContext, input: ProviderRuntimeReplayAttemptInput) {
    const attempt = await this.reverseEngineeringPersistence.createReplayAttempt({
      consultationId: context.consultationId,
      providerCode: context.providerCode,
      traceId: input.traceId ?? null,
      requestUrl: input.requestUrl,
      requestMethod: input.requestMethod,
      requestHeaders: input.requestHeaders ?? null,
      requestBody: input.requestBody ?? null,
      responseStatus: input.responseStatus ?? null,
      responseBodyPreview: input.responseBodyPreview ?? null,
      status: input.status as ReplayStatus,
      metadata: input.metadata
    });

    await this.emitEvent(context, {
      type: EXECUTION_EVENT_TYPES.REQUEST_REPLAY_EXECUTED,
      level: input.status === "FAILED" ? "WARN" : "INFO",
      message: "Controlled request replay recorded",
      metadata: {
        replayAttemptId: attempt.id,
        replayStatus: attempt.status,
        requestUrl: attempt.requestUrl
      }
    });

    return {
      id: attempt.id,
      consultationId: attempt.consultationId,
      providerCode: attempt.providerCode,
      traceId: attempt.traceId,
      requestUrl: attempt.requestUrl,
      requestMethod: attempt.requestMethod,
      requestHeaders: (attempt.requestHeaders as Record<string, unknown> | null) ?? null,
      requestBody: (attempt.requestBody as Record<string, unknown> | null) ?? null,
      responseStatus: attempt.responseStatus,
      responseBodyPreview: attempt.responseBodyPreview,
      status: attempt.status,
      metadata: (attempt.metadata as Record<string, unknown> | null) ?? null,
      createdAt: attempt.createdAt.toISOString()
    };
  }

  async persistReplayResult(context: ProviderExecutionContext, input: ProviderRuntimeReplayResultInput) {
    const result = await this.reverseEngineeringPersistence.createReplayResult({
      consultationId: context.consultationId,
      providerCode: context.providerCode,
      replayAttemptId: input.replayAttemptId ?? null,
      requestUrl: input.requestUrl,
      requestMethod: input.requestMethod,
      requestHeaders: input.requestHeaders ?? null,
      requestBody: input.requestBody ?? null,
      responseStatus: input.responseStatus ?? null,
      responseHeaders: input.responseHeaders ?? null,
      responseBodyPreview: input.responseBodyPreview ?? null,
      durationMs: input.durationMs ?? null,
      status: input.status as ReplayStatus,
      metadata: input.metadata
    });

    return {
      id: result.id,
      consultationId: result.consultationId,
      providerCode: result.providerCode,
      replayAttemptId: result.replayAttemptId,
      requestUrl: result.requestUrl,
      requestMethod: result.requestMethod,
      requestHeaders: (result.requestHeaders as Record<string, unknown> | null) ?? null,
      requestBody: (result.requestBody as Record<string, unknown> | null) ?? null,
      responseStatus: result.responseStatus,
      responseHeaders: (result.responseHeaders as Record<string, unknown> | null) ?? null,
      responseBodyPreview: result.responseBodyPreview,
      durationMs: result.durationMs,
      status: result.status,
      metadata: (result.metadata as Record<string, unknown> | null) ?? null,
      createdAt: result.createdAt.toISOString()
    };
  }

  async upsertCheckpointState(context: ProviderExecutionContext, input: ProviderRuntimeCheckpointInput) {
    const checkpoint = await this.reverseEngineeringPersistence.upsertCheckpointState({
      consultationId: context.consultationId,
      providerCode: context.providerCode,
      checkpointKey: input.checkpointKey,
      stage: input.stage,
      status: input.status as CheckpointStatus,
      payload: input.payload
    });

    if (input.status === CHECKPOINT_STATUSES.PENDING) {
      await this.emitEvent(context, {
        type: EXECUTION_EVENT_TYPES.SAFE_CHECKPOINT_REACHED,
        level: "WARN",
        message: "Safe checkpoint reached",
        metadata: {
          checkpointId: checkpoint.id,
          checkpointKey: checkpoint.checkpointKey,
          stage: checkpoint.stage
        }
      });
    }

    return {
      id: checkpoint.id,
      consultationId: checkpoint.consultationId,
      providerCode: checkpoint.providerCode,
      checkpointKey: checkpoint.checkpointKey,
      stage: checkpoint.stage,
      status: checkpoint.status,
      payload: (checkpoint.payload as Record<string, unknown> | null) ?? null,
      createdAt: checkpoint.createdAt.toISOString(),
      updatedAt: checkpoint.updatedAt.toISOString(),
      releasedAt: checkpoint.releasedAt?.toISOString() ?? null
    };
  }

  async persistPdfInterception(context: ProviderExecutionContext, input: ProviderRuntimePdfInterceptionInput) {
    const interception = await this.reverseEngineeringPersistence.createPdfInterception({
      consultationId: context.consultationId,
      providerCode: context.providerCode,
      requestUrl: input.requestUrl,
      requestMethod: input.requestMethod,
      responseStatus: input.responseStatus ?? null,
      contentType: input.contentType ?? null,
      contentLength: input.contentLength ?? null,
      fileName: input.fileName ?? null,
      finalUrl: input.finalUrl ?? null,
      status: input.status as PdfInterceptionStatus,
      requestHeaders: input.requestHeaders ?? null,
      responseHeaders: input.responseHeaders ?? null,
      requestBody: input.requestBody ?? null,
      metadata: input.metadata
    });

    await this.emitEvent(context, {
      type: EXECUTION_EVENT_TYPES.PDF_INTERCEPTED,
      level: "WARN",
      message: "PDF interception persisted",
      metadata: {
        pdfInterceptionId: interception.id,
        status: interception.status,
        requestUrl: interception.requestUrl
      }
    });

    return {
      id: interception.id,
      consultationId: interception.consultationId,
      providerCode: interception.providerCode,
      requestUrl: interception.requestUrl,
      requestMethod: interception.requestMethod,
      responseStatus: interception.responseStatus,
      contentType: interception.contentType,
      contentLength: interception.contentLength,
      fileName: interception.fileName,
      finalUrl: interception.finalUrl,
      status: interception.status as keyof typeof PDF_INTERCEPTION_STATUSES,
      requestHeaders: (interception.requestHeaders as Record<string, unknown> | null) ?? null,
      responseHeaders: (interception.responseHeaders as Record<string, unknown> | null) ?? null,
      requestBody: (interception.requestBody as Record<string, unknown> | null) ?? null,
      metadata: (interception.metadata as Record<string, unknown> | null) ?? null,
      createdAt: interception.createdAt.toISOString()
    };
  }

  async persistResponseDiff(context: ProviderExecutionContext, input: ProviderRuntimeResponseDiffInput) {
    const diff = await this.reverseEngineeringPersistence.createResponseDiff({
      consultationId: context.consultationId,
      providerCode: context.providerCode,
      diffKey: input.diffKey,
      leftSource: input.leftSource,
      rightSource: input.rightSource,
      status: input.status as ResponseDiffStatus,
      summary: input.summary ?? null,
      diffJson: input.diffJson ?? null,
      metadata: input.metadata
    });

    await this.emitEvent(context, {
      type: EXECUTION_EVENT_TYPES.RESPONSE_DIFF_CAPTURED,
      level: diff.status === "DIFFERENT" ? "WARN" : "INFO",
      message: "Response diff persisted",
      metadata: {
        responseDiffId: diff.id,
        diffKey: diff.diffKey,
        status: diff.status
      }
    });

    return {
      id: diff.id,
      consultationId: diff.consultationId,
      providerCode: diff.providerCode,
      diffKey: diff.diffKey,
      leftSource: diff.leftSource,
      rightSource: diff.rightSource,
      status: diff.status as keyof typeof RESPONSE_DIFF_STATUSES,
      summary: diff.summary,
      diffJson: (diff.diffJson as Record<string, unknown> | null) ?? null,
      metadata: (diff.metadata as Record<string, unknown> | null) ?? null,
      createdAt: diff.createdAt.toISOString()
    };
  }

  async persistProtocolStep(context: ProviderExecutionContext, input: ProviderRuntimeProtocolStepInput) {
    const step = await this.reverseEngineeringPersistence.createProtocolStep({
      consultationId: context.consultationId,
      providerCode: context.providerCode,
      stepKey: input.stepKey,
      stepKind: input.stepKind as ProtocolStepKind,
      sequence: input.sequence,
      requestUrl: input.requestUrl ?? null,
      requestMethod: input.requestMethod ?? null,
      requestHeaders: input.requestHeaders ?? null,
      requestBody: input.requestBody ?? null,
      responseStatus: input.responseStatus ?? null,
      responseHeaders: input.responseHeaders ?? null,
      responseBodyPreview: input.responseBodyPreview ?? null,
      cookies: input.cookies ?? null,
      metadata: input.metadata
    });

    await this.emitEvent(context, {
      type: EXECUTION_EVENT_TYPES.PROTOCOL_STEP_CAPTURED,
      level: "INFO",
      message: "Protocol step persisted",
      metadata: {
        protocolStepId: step.id,
        stepKey: step.stepKey,
        stepKind: step.stepKind,
        sequence: step.sequence
      }
    });

    return {
      id: step.id,
      consultationId: step.consultationId,
      providerCode: step.providerCode,
      stepKey: step.stepKey,
      stepKind: step.stepKind as keyof typeof PROTOCOL_STEP_KINDS,
      sequence: step.sequence,
      requestUrl: step.requestUrl,
      requestMethod: step.requestMethod,
      requestHeaders: (step.requestHeaders as Record<string, unknown> | null) ?? null,
      requestBody: (step.requestBody as Record<string, unknown> | null) ?? null,
      responseStatus: step.responseStatus,
      responseHeaders: (step.responseHeaders as Record<string, unknown> | null) ?? null,
      responseBodyPreview: step.responseBodyPreview,
      cookies: (step.cookies as Record<string, unknown> | null) ?? null,
      metadata: (step.metadata as Record<string, unknown> | null) ?? null,
      createdAt: step.createdAt.toISOString()
    };
  }

  async updateConsultationStatus(
    context: ProviderExecutionContext,
    input: ProviderRuntimeStatusUpdateInput
  ) {
    const current = await this.prisma.consultation.findUnique({
      where: {
        id: context.consultationId
      },
      select: {
        metadata: true
      }
    });

    await this.prisma.consultation.update({
      where: {
        id: context.consultationId
      },
      data: {
        status: input.status as ConsultationStatus,
        errorMessage: input.errorMessage ?? undefined,
        metadata: input.metadata
          ? {
              ...((current?.metadata as Record<string, unknown> | null) ?? {}),
              ...(input.metadata ?? {})
            } as Prisma.InputJsonValue
          : undefined
      }
    });
  }

  async persistCaptchaSolverAttempt(
    context: ProviderExecutionContext,
    input: ProviderRuntimeCaptchaSolverAttemptInput
  ) {
    const attempt = await this.captchaSolverPersistence.createAttempt({
      consultationId: context.consultationId,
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
      metadata: input.metadata
    });

    return {
      id: attempt.id,
      consultationId: attempt.consultationId,
      providerId: attempt.providerId,
      siteKey: attempt.siteKey,
      solverProvider: attempt.solverProvider,
      requestId: attempt.requestId,
      captchaType: attempt.captchaType,
      tokenReceived: attempt.tokenReceived,
      success: attempt.success,
      failureReason: attempt.failureReason,
      latencyMs: attempt.latencyMs,
      cost: attempt.cost ? Number(attempt.cost) : null,
      metadata: (attempt.metadata as Record<string, unknown> | null) ?? null,
      createdAt: attempt.createdAt.toISOString(),
      updatedAt: attempt.updatedAt.toISOString()
    };
  }

  async invalidateSession(context: ProviderExecutionContext, sessionId: string, reason: string) {
    await this.providerSessions.invalidateSession(sessionId, {
      reason
    });
  }

  async acquireScopedLock(scope: string, leaseMs: number) {
    const token = randomUUID();
    const acquired = await this.distributedLockService.acquire(scope, token, leaseMs);
    return acquired ? token : null;
  }

  async releaseScopedLock(scope: string, token: string) {
    await this.distributedLockService.release(scope, token);
  }

  async recordMetric(_metricName: string) {
    return;
  }
}

export const providerRuntimeBinding = {
  provide: PROVIDER_RUNTIME_TOKEN,
  useClass: WorkerProviderRuntimeService
};
