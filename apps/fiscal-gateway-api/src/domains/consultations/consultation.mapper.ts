import path from "path";
import {
  CheckpointState,
  CaptchaSolverAttempt,
  Consultation,
  ConsultationEvidence,
  ExecutionEvent,
  NetworkTrace,
  NormalizedDebt,
  PdfInterception,
  PortalMapping,
  ProtocolStep,
  Provider,
  ReplayAttempt,
  ReplayResult,
  ResponseDiff
} from "@prisma/client";
import { ConsultationResponseDto } from "./dto/consultation-response.dto";

type ConsultationWithRelations = Consultation & {
  provider: Provider;
  normalizedDebts: NormalizedDebt[];
  executionEvents: ExecutionEvent[];
  evidences: ConsultationEvidence[];
  networkTraces: NetworkTrace[];
  portalMappings: PortalMapping[];
  replayAttempts: ReplayAttempt[];
  replayResults: ReplayResult[];
  checkpointStates: CheckpointState[];
  captchaSolverAttempts: CaptchaSolverAttempt[];
  pdfInterceptions: PdfInterception[];
  responseDiffs: ResponseDiff[];
  protocolSteps: ProtocolStep[];
};

export function toConsultationResponseDto(
  consultation: ConsultationWithRelations
): ConsultationResponseDto {
  return {
    id: consultation.id,
    correlationId: consultation.correlationId,
    tenantId: consultation.tenantId,
    workspaceId: consultation.workspaceId,
    providerId: consultation.providerId,
    providerCode: consultation.provider.code,
    municipalRegistration: consultation.municipalRegistration,
    status: consultation.status,
    retryCount: consultation.retryCount,
    maxRetries: consultation.maxRetries,
    metadata: (consultation.metadata as Record<string, unknown> | null) ?? null,
    queuedAt: consultation.queuedAt.toISOString(),
    startedAt: consultation.startedAt?.toISOString() ?? null,
    requestedAt: consultation.requestedAt.toISOString(),
    completedAt: consultation.completedAt?.toISOString() ?? null,
    failedAt: consultation.failedAt?.toISOString() ?? null,
    errorMessage: consultation.errorMessage,
    debts: consultation.normalizedDebts.map((debt) => ({
      id: debt.id,
      debtType: debt.debtType,
      debtYear: debt.debtYear ?? null,
      debtReference: debt.debtReference,
      principalAmount: Number(debt.principalAmount),
      penaltyAmount: Number(debt.penaltyAmount),
      interestAmount: Number(debt.interestAmount),
      totalAmount: Number(debt.totalAmount),
      dueDate: debt.dueDate?.toISOString() ?? null,
      metadata: (debt.metadata as Record<string, unknown> | null) ?? null,
      createdAt: debt.createdAt.toISOString()
    })),
    evidences: consultation.evidences.map((evidence) => ({
      id: evidence.id,
      providerCode: evidence.providerCode,
      evidenceType: evidence.evidenceType,
      filePath: path.basename(evidence.filePath),
      checksum: evidence.checksum,
      mimeType: evidence.mimeType,
      metadata: (evidence.metadata as Record<string, unknown> | null) ?? null,
      createdAt: evidence.createdAt.toISOString()
    })),
    networkTraces: consultation.networkTraces.map((trace) => ({
      id: trace.id,
      consultationId: trace.consultationId,
      providerCode: trace.providerCode,
      traceType: trace.traceType,
      requestUrl: trace.requestUrl,
      requestMethod: trace.requestMethod,
      requestHeaders: (trace.requestHeaders as Record<string, unknown> | null) ?? null,
      requestBody: (trace.requestBody as Record<string, unknown> | null) ?? null,
      responseStatus: trace.responseStatus,
      responseHeaders: (trace.responseHeaders as Record<string, unknown> | null) ?? null,
      responseBodyPreview: trace.responseBodyPreview,
      metadata: (trace.metadata as Record<string, unknown> | null) ?? null,
      createdAt: trace.createdAt.toISOString()
    })),
    portalMappings: consultation.portalMappings.map((mapping) => ({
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
    })),
    replayAttempts: consultation.replayAttempts.map((attempt) => ({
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
    })),
    replayResults: consultation.replayResults.map((result) => ({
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
    })),
    checkpointStates: consultation.checkpointStates.map((checkpoint) => ({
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
    })),
    captchaSolverAttempts: consultation.captchaSolverAttempts.map((attempt) => ({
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
    })),
    pdfInterceptions: consultation.pdfInterceptions.map((interception) => ({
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
      status: interception.status,
      requestHeaders: (interception.requestHeaders as Record<string, unknown> | null) ?? null,
      responseHeaders: (interception.responseHeaders as Record<string, unknown> | null) ?? null,
      requestBody: (interception.requestBody as Record<string, unknown> | null) ?? null,
      metadata: (interception.metadata as Record<string, unknown> | null) ?? null,
      createdAt: interception.createdAt.toISOString()
    })),
    responseDiffs: consultation.responseDiffs.map((diff) => ({
      id: diff.id,
      consultationId: diff.consultationId,
      providerCode: diff.providerCode,
      diffKey: diff.diffKey,
      leftSource: diff.leftSource,
      rightSource: diff.rightSource,
      status: diff.status,
      summary: diff.summary,
      diffJson: (diff.diffJson as Record<string, unknown> | null) ?? null,
      metadata: (diff.metadata as Record<string, unknown> | null) ?? null,
      createdAt: diff.createdAt.toISOString()
    })),
    protocolSteps: consultation.protocolSteps.map((step) => ({
      id: step.id,
      consultationId: step.consultationId,
      providerCode: step.providerCode,
      stepKey: step.stepKey,
      stepKind: step.stepKind,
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
    })),
    events: consultation.executionEvents.map((event) => ({
      id: event.id,
      type: event.type,
      event: event.type,
      level: event.level,
      message: event.message,
      createdAt: event.createdAt.toISOString(),
      metadata: (event.metadata as Record<string, unknown> | null) ?? null
    }))
  };
}
