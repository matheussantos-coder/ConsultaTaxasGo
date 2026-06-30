import {
  CaptchaProviderIdValue,
  CheckpointStatusValue,
  ClientContactRoleValue,
  ClientDocumentTypeValue,
  ClientProviderAccountStatusValue,
  ClientStatusValue,
  ConsultationEvidenceTypeValue,
  ConsultationStatusValue,
  EmailAttachmentIntentValue,
  EmailAttachmentSourceTypeValue,
  EmailAttachmentStatusValue,
  EmailChannelValue,
  EmailDeliveryModeValue,
  EmailDispatchStatusValue,
  EmailEventTypeValue,
  ExecutionEventTypeValue,
  GoianiaFlowModeValue,
  NetworkTraceTypeValue,
  PdfInterceptionStatusValue,
  ProtocolStepKindValue,
  ProviderErrorCategoryValue,
  ReplayStatusValue,
  ResponseDiffStatusValue,
  UserRole
} from "./constants";

export interface JwtPrincipal {
  sub: string;
  email: string;
  tenantId: string;
  workspaceId: string;
  roles: UserRole[];
}

export interface ConsultationJobPayload {
  consultationId: string;
  tenantId: string;
  workspaceId: string;
  providerId: string;
  providerCode: string;
  correlationId: string;
  municipalRegistration: string;
  attempt: number;
  enqueuedAt?: string;
}

export interface DailyBatchJobPayload {
  trigger: "scheduled" | "manual";
  requestedDate?: string;
  dryRun?: boolean;
  force?: boolean;
  requestedBy?: string;
  cityOrder?: string[];
}

export interface EmailDispatchJobPayload {
  consultationId: string;
  tenantId: string;
  workspaceId: string;
  trigger: "daily-batch" | "manual";
  dryRun: boolean;
  batchId?: string;
  cityCode?: string;
  dailyRunId?: string;
  referenceDate?: string;
  manualReprocess?: boolean;
}

export interface ProviderMockDebt {
  type: string;
  year: number;
  amount: number;
  dueDate?: string;
  description?: string;
  principalAmount?: number;
  penaltyAmount?: number;
  interestAmount?: number;
  installment?: number;
  rubrica?: number;
  refam?: number;
  municipalKey?: string;
  municipalMetadata?: Record<string, unknown>;
}

export interface ProviderExecutionPayload {
  consultationId: string;
  tenantId: string;
  workspaceId: string;
  providerId: string;
  providerCode: string;
  municipalRegistration: string;
  correlationId: string;
  retryCount: number;
  metadata?: Record<string, unknown>;
  runtime?: ProviderOperationalRuntime;
}

export interface ProviderExecutionContext {
  consultationId: string;
  tenantId: string;
  workspaceId: string;
  providerId: string;
  providerCode: string;
  municipalRegistration: string;
  correlationId: string;
  retryCount: number;
}

export interface ProviderExecutionResult {
  requestPayload: Record<string, unknown>;
  responsePayload: {
    debts: ProviderMockDebt[];
    provider: string;
    municipalRegistration: string;
    generatedAt: string;
    correlationId: string;
    ownerName?: string;
    validityDate?: string;
  };
  metadata?: Record<string, unknown>;
  partial?: boolean;
}

export interface ProviderExecutionPolicy {
  providerCode?: string;
  retryLimit: number;
  retryBackoffMs: number;
  timeoutMs: number;
  staleLockTimeoutMs: number;
  staleAfterMs?: number;
  lockLeaseMs: number;
  lockRenewIntervalMs: number;
  retryableErrors?: string[];
  nonRetryableErrors?: string[];
  concurrencyLimit?: number;
  cooldownMs?: number;
  jitterMs?: number;
}

export interface ProviderOperationalRuntime {
  emitOperationalEvent(input: {
    name: string;
    level?: "INFO" | "WARN" | "ERROR";
    message: string;
    durationMs?: number;
    partial?: boolean;
    debtCount?: number;
    metadata?: Record<string, unknown>;
  }): Promise<void>;
}

export interface ProviderSessionRecord {
  id: string;
  providerCode: string;
  sessionStatus: string;
  sessionKey: string | null;
  metadata: Record<string, unknown> | null;
  expiresAt: string | null;
  lastUsedAt: string | null;
  invalidatedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ConsultationEvidenceRecord {
  id: string;
  consultationId: string;
  providerCode: string;
  evidenceType: ConsultationEvidenceTypeValue;
  filePath: string;
  checksum: string;
  mimeType: string;
  metadata: Record<string, unknown> | null;
  createdAt: string;
}

export interface ClientRecord {
  id: string;
  tenantId: string;
  workspaceId: string;
  taxpayerId: string | null;
  name: string;
  document: string;
  documentType: ClientDocumentTypeValue;
  status: ClientStatusValue;
  metadata: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
}

export interface ClientContactRecord {
  id: string;
  clientId: string;
  email: string;
  name: string | null;
  role: ClientContactRoleValue;
  isPrimary: boolean;
  isBilling: boolean;
  isActive: boolean;
  verifiedAt: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
}

export interface ClientProviderAccountRecord {
  id: string;
  tenantId: string;
  workspaceId: string;
  clientId: string;
  providerId: string;
  municipalRegistration: string;
  taxpayerId: string | null;
  externalAccountRef: string | null;
  status: ClientProviderAccountStatusValue;
  metadata: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
}

export interface EmailAttachmentRecord {
  id: string;
  emailDispatchId: string;
  consultationEvidenceId: string | null;
  sourceType: EmailAttachmentSourceTypeValue;
  fileName: string;
  filePath: string;
  mimeType: string;
  checksum: string | null;
  sizeBytes: number | null;
  attachIntent: EmailAttachmentIntentValue;
  attachStatus: EmailAttachmentStatusValue;
  providerAttachmentRef: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: string;
}

export interface EmailEventRecord {
  id: string;
  emailDispatchId: string;
  providerMessageId: string | null;
  eventType: EmailEventTypeValue;
  eventAt: string;
  source: string;
  payload: Record<string, unknown> | null;
  createdAt: string;
}

export interface EmailDispatchRecord {
  id: string;
  tenantId: string;
  workspaceId: string;
  clientId: string;
  consultationId: string | null;
  providerId: string | null;
  clientProviderAccountId: string | null;
  correlationId: string;
  channel: EmailChannelValue;
  templateKey: string;
  subject: string;
  bodyText: string;
  bodyHtml: string | null;
  fromEmail: string;
  toEmails: string[];
  ccEmails: string[];
  bccEmails: string[];
  headers: Record<string, string> | null;
  status: EmailDispatchStatusValue;
  providerName: string;
  providerMessageId: string | null;
  providerLocation: string | null;
  providerHttpStatus: number | null;
  scheduledFor: string | null;
  requestedAt: string;
  dispatchedAt: string | null;
  acceptedAt: string | null;
  failedAt: string | null;
  lastStatusCheckAt: string | null;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
}

export interface EmailDispatchCreateInput {
  tenantId: string;
  workspaceId: string;
  clientId: string;
  consultationId?: string;
  templateKey: string;
  includeAttachments?: boolean;
  correlationId: string;
}

export interface EmailDispatchResult {
  dispatch: EmailDispatchRecord;
  attachments: EmailAttachmentRecord[];
  events: EmailEventRecord[];
}

export interface EmailRecipientResolutionResult {
  clientId: string;
  primaryContactId: string;
  toEmails: string[];
  ccEmails: string[];
  bccEmails: string[];
  metadata?: Record<string, unknown>;
}

export interface EmailAttachmentResolutionResult {
  attachments: Array<{
    consultationEvidenceId?: string;
    sourceType: EmailAttachmentSourceTypeValue;
    fileName: string;
    filePath: string;
    mimeType: string;
    checksum?: string | null;
    sizeBytes?: number | null;
    attachIntent: EmailAttachmentIntentValue;
    attachStatus: EmailAttachmentStatusValue;
    metadata?: Record<string, unknown>;
  }>;
}

export interface EmailTemplateRenderResult {
  templateKey: string;
  subject: string;
  bodyText: string;
  bodyHtml?: string;
  metadata?: Record<string, unknown>;
}

export interface EmailProviderSendInput {
  fromEmail: string;
  toEmails: string[];
  ccEmails?: string[];
  bccEmails?: string[];
  subject: string;
  bodyText: string;
  bodyHtml?: string;
  headers?: Record<string, string>;
}

export interface EmailProviderSendResult {
  accepted: boolean;
  httpStatus: number;
  providerMessageId?: string | null;
  providerLocation?: string | null;
  rawResponse?: unknown;
}

export interface LocawebSendMessageInput {
  from: string;
  to: string | string[];
  subject: string;
  body: string;
  cc?: string | string[];
  bcc?: string | string[];
  headers?: Record<string, string>;
}

export interface LocawebSendMessageResult {
  httpStatus: number;
  accepted: boolean;
  locationHeader?: string | null;
  providerMessageId?: string | null;
  rawResponse?: unknown;
}

export interface LocawebMessageStatusResult {
  httpStatus: number;
  providerMessageId: string;
  found: boolean;
  status?: string | null;
  rawResponse?: unknown;
}

export interface EmailSendDispatchInput {
  dispatchId: string;
  tenantId: string;
  workspaceId: string;
}

export interface EmailSendDispatchResult {
  dispatch: EmailDispatchRecord;
  events: EmailEventRecord[];
  deliveryMode: EmailDeliveryModeValue;
  providerCalled: boolean;
  testModeApplied: boolean;
  effectiveRecipients: string[];
}

export interface EmailDispatchStatusPollResult {
  dispatch: EmailDispatchRecord;
  events: EmailEventRecord[];
  providerStatus: string | null;
  providerMessageId: string | null;
  providerHttpStatus: number | null;
  statusAvailable: boolean;
}

export interface NetworkTraceRecord {
  id: string;
  consultationId: string;
  providerCode: string;
  traceType: NetworkTraceTypeValue;
  requestUrl: string;
  requestMethod: string;
  requestHeaders: Record<string, unknown> | null;
  requestBody: Record<string, unknown> | null;
  responseStatus: number | null;
  responseHeaders: Record<string, unknown> | null;
  responseBodyPreview: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: string;
}

export interface PortalMappingRecord {
  id: string;
  consultationId: string;
  providerCode: string;
  routeUrl: string;
  pageTitle: string | null;
  mappingStage: string;
  forms: Record<string, unknown> | null;
  hiddenFields: Record<string, unknown> | null;
  cookies: Record<string, unknown> | null;
  scripts: Record<string, unknown> | null;
  metadata: Record<string, unknown> | null;
  createdAt: string;
}

export interface ReplayAttemptRecord {
  id: string;
  consultationId: string;
  providerCode: string;
  traceId: string | null;
  requestUrl: string;
  requestMethod: string;
  requestHeaders: Record<string, unknown> | null;
  requestBody: Record<string, unknown> | null;
  responseStatus: number | null;
  responseBodyPreview: string | null;
  status: ReplayStatusValue;
  metadata: Record<string, unknown> | null;
  createdAt: string;
}

export interface CheckpointStateRecord {
  id: string;
  consultationId: string;
  providerCode: string;
  checkpointKey: string;
  stage: string;
  status: CheckpointStatusValue;
  payload: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
  releasedAt: string | null;
}

export interface PdfInterceptionRecord {
  id: string;
  consultationId: string;
  providerCode: string;
  requestUrl: string;
  requestMethod: string;
  responseStatus: number | null;
  contentType: string | null;
  contentLength: number | null;
  fileName: string | null;
  finalUrl: string | null;
  status: PdfInterceptionStatusValue;
  requestHeaders: Record<string, unknown> | null;
  responseHeaders: Record<string, unknown> | null;
  requestBody: Record<string, unknown> | null;
  metadata: Record<string, unknown> | null;
  createdAt: string;
}

export interface ResponseDiffRecord {
  id: string;
  consultationId: string;
  providerCode: string;
  diffKey: string;
  leftSource: string;
  rightSource: string;
  status: ResponseDiffStatusValue;
  summary: string | null;
  diffJson: Record<string, unknown> | null;
  metadata: Record<string, unknown> | null;
  createdAt: string;
}

export interface CaptchaSolverAttemptRecord {
  id: string;
  consultationId: string;
  providerId: string;
  siteKey: string;
  solverProvider: string;
  requestId: string | null;
  captchaType: string;
  tokenReceived: boolean;
  success: boolean;
  failureReason: string | null;
  latencyMs: number | null;
  cost: number | null;
  metadata: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProtocolStepRecord {
  id: string;
  consultationId: string;
  providerCode: string;
  stepKey: string;
  stepKind: ProtocolStepKindValue;
  sequence: number;
  requestUrl: string | null;
  requestMethod: string | null;
  requestHeaders: Record<string, unknown> | null;
  requestBody: Record<string, unknown> | null;
  responseStatus: number | null;
  responseHeaders: Record<string, unknown> | null;
  responseBodyPreview: string | null;
  cookies: Record<string, unknown> | null;
  metadata: Record<string, unknown> | null;
  createdAt: string;
}

export interface ReplayResultRecord {
  id: string;
  consultationId: string;
  providerCode: string;
  replayAttemptId: string | null;
  requestUrl: string;
  requestMethod: string;
  requestHeaders: Record<string, unknown> | null;
  requestBody: Record<string, unknown> | null;
  responseStatus: number | null;
  responseHeaders: Record<string, unknown> | null;
  responseBodyPreview: string | null;
  durationMs: number | null;
  status: ReplayStatusValue;
  metadata: Record<string, unknown> | null;
  createdAt: string;
}

export interface GoianiaDueDateSelection {
  selectedDate: string;
  selectionStrategy:
    | "FIRST_AVAILABLE_BUSINESS_DAY"
    | "FIRST_RENDERED_SELECT_OPTION"
    | "FIRST_PORTAL_DROPDOWN_BUSINESS_DAY"
    | "LOCAL_NEXT_BUSINESS_DAY_FALLBACK";
  source: "WEBSERVICE" | "SELECT" | "PORTAL_DROPDOWN" | "LOCAL_FALLBACK";
  fallbackApplied: boolean;
  selectedLabel?: string;
  optionsCount?: number;
}

export interface CaptchaProviderSelectionRecord {
  primary: CaptchaProviderIdValue;
  fallback: CaptchaProviderIdValue | null;
  failoverEnabled: boolean;
  timeoutMs: number;
  maxRetries: number;
}

export interface GoianiaPortalTributosFlowSummary {
  flowMode: GoianiaFlowModeValue;
  selectedDueDate?: string;
  dueDateSource?: string;
  dueDateSelectionStrategy?: string;
  captchaProvider?: string;
  captchaSolved?: boolean;
  debtsDetected?: boolean;
  debtsCount?: number;
  duamKey?: string;
  duamUrl?: string;
  finalArtifactType?: "HTML" | "PDF";
}

export interface ProviderRuntimeEventInput {
  type: ExecutionEventTypeValue;
  level: "INFO" | "WARN" | "ERROR";
  message: string;
  metadata?: Record<string, unknown>;
}

export interface ProviderRuntimeEvidenceInput {
  evidenceType: ConsultationEvidenceTypeValue;
  fileName: string;
  content: Uint8Array | string;
  mimeType: string;
  metadata?: Record<string, unknown>;
}

export interface ProviderRuntimeTraceInput {
  traceType: NetworkTraceTypeValue;
  requestUrl: string;
  requestMethod: string;
  requestHeaders?: Record<string, unknown> | null;
  requestBody?: Record<string, unknown> | null;
  responseStatus?: number | null;
  responseHeaders?: Record<string, unknown> | null;
  responseBodyPreview?: string | null;
  metadata?: Record<string, unknown>;
}

export interface ProviderRuntimePortalMappingInput {
  routeUrl: string;
  pageTitle?: string | null;
  mappingStage: string;
  forms?: Record<string, unknown> | null;
  hiddenFields?: Record<string, unknown> | null;
  cookies?: Record<string, unknown> | null;
  scripts?: Record<string, unknown> | null;
  metadata?: Record<string, unknown>;
}

export interface ProviderRuntimeReplayAttemptInput {
  traceId?: string | null;
  requestUrl: string;
  requestMethod: string;
  requestHeaders?: Record<string, unknown> | null;
  requestBody?: Record<string, unknown> | null;
  responseStatus?: number | null;
  responseBodyPreview?: string | null;
  status: ReplayStatusValue;
  metadata?: Record<string, unknown>;
}

export interface ProviderRuntimeCheckpointInput {
  checkpointKey: string;
  stage: string;
  status: CheckpointStatusValue;
  payload?: Record<string, unknown>;
}

export interface ProviderRuntimePdfInterceptionInput {
  requestUrl: string;
  requestMethod: string;
  responseStatus?: number | null;
  contentType?: string | null;
  contentLength?: number | null;
  fileName?: string | null;
  finalUrl?: string | null;
  status: PdfInterceptionStatusValue;
  requestHeaders?: Record<string, unknown> | null;
  responseHeaders?: Record<string, unknown> | null;
  requestBody?: Record<string, unknown> | null;
  metadata?: Record<string, unknown>;
}

export interface ProviderRuntimeResponseDiffInput {
  diffKey: string;
  leftSource: string;
  rightSource: string;
  status: ResponseDiffStatusValue;
  summary?: string | null;
  diffJson?: Record<string, unknown> | null;
  metadata?: Record<string, unknown>;
}

export interface ProviderRuntimeProtocolStepInput {
  stepKey: string;
  stepKind: ProtocolStepKindValue;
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
}

export interface ProviderRuntimeStatusUpdateInput {
  status: ConsultationStatusValue;
  errorMessage?: string | null;
  metadata?: Record<string, unknown>;
}

export interface ProviderRuntimeCaptchaSolverAttemptInput {
  providerId: string;
  siteKey: string;
  solverProvider: string;
  requestId?: string | null;
  captchaType: string;
  tokenReceived: boolean;
  success: boolean;
  failureReason?: string | null;
  latencyMs?: number | null;
  cost?: number | null;
  metadata?: Record<string, unknown>;
}

export interface ProviderRuntimeReplayResultInput {
  replayAttemptId?: string | null;
  requestUrl: string;
  requestMethod: string;
  requestHeaders?: Record<string, unknown> | null;
  requestBody?: Record<string, unknown> | null;
  responseStatus?: number | null;
  responseHeaders?: Record<string, unknown> | null;
  responseBodyPreview?: string | null;
  durationMs?: number | null;
  status: ReplayStatusValue;
  metadata?: Record<string, unknown>;
}

export interface ProviderSessionUpsertInput {
  providerCode: string;
  sessionKey: string;
  status: string;
  metadata?: Record<string, unknown>;
  expiresAt?: string | null;
}

export interface ProviderRuntimeBridge {
  emitEvent(context: ProviderExecutionContext, input: ProviderRuntimeEventInput): Promise<void>;
  persistEvidence(
    context: ProviderExecutionContext,
    input: ProviderRuntimeEvidenceInput
  ): Promise<ConsultationEvidenceRecord>;
  getActiveSession(context: ProviderExecutionContext): Promise<ProviderSessionRecord | null>;
  upsertSession(
    context: ProviderExecutionContext,
    input: ProviderSessionUpsertInput
  ): Promise<ProviderSessionRecord>;
  persistNetworkTrace(
    context: ProviderExecutionContext,
    input: ProviderRuntimeTraceInput
  ): Promise<NetworkTraceRecord>;
  persistPortalMapping(
    context: ProviderExecutionContext,
    input: ProviderRuntimePortalMappingInput
  ): Promise<PortalMappingRecord>;
  persistReplayAttempt(
    context: ProviderExecutionContext,
    input: ProviderRuntimeReplayAttemptInput
  ): Promise<ReplayAttemptRecord>;
  persistReplayResult(
    context: ProviderExecutionContext,
    input: ProviderRuntimeReplayResultInput
  ): Promise<ReplayResultRecord>;
  upsertCheckpointState(
    context: ProviderExecutionContext,
    input: ProviderRuntimeCheckpointInput
  ): Promise<CheckpointStateRecord>;
  persistPdfInterception(
    context: ProviderExecutionContext,
    input: ProviderRuntimePdfInterceptionInput
  ): Promise<PdfInterceptionRecord>;
  persistResponseDiff(
    context: ProviderExecutionContext,
    input: ProviderRuntimeResponseDiffInput
  ): Promise<ResponseDiffRecord>;
  persistProtocolStep(
    context: ProviderExecutionContext,
    input: ProviderRuntimeProtocolStepInput
  ): Promise<ProtocolStepRecord>;
  updateConsultationStatus(
    context: ProviderExecutionContext,
    input: ProviderRuntimeStatusUpdateInput
  ): Promise<void>;
  persistCaptchaSolverAttempt(
    context: ProviderExecutionContext,
    input: ProviderRuntimeCaptchaSolverAttemptInput
  ): Promise<CaptchaSolverAttemptRecord>;
  invalidateSession(context: ProviderExecutionContext, sessionId: string, reason: string): Promise<void>;
  acquireScopedLock(scope: string, leaseMs: number): Promise<string | null>;
  releaseScopedLock(scope: string, token: string): Promise<void>;
  recordMetric(metricName: string): Promise<void>;
}

export interface MunicipalProvider {
  readonly code: string;
  executeConsultation(
    payload: ProviderExecutionPayload
  ): Promise<ProviderExecutionResult>;
}

export interface ProviderExecutionDto {
  consultationId: string;
  tenantId: string;
  workspaceId: string;
  providerId: string;
  providerCode: string;
  municipalRegistration: string;
  correlationId: string;
  retryCount: number;
}

export interface NormalizedDebtRecord {
  debtType: string;
  debtYear?: number;
  debtReference: string;
  principalAmount: number;
  penaltyAmount: number;
  interestAmount: number;
  totalAmount: number;
  dueDate?: string;
  metadata?: Record<string, unknown>;
}

export interface ExecutionEventRecord {
  type: ExecutionEventTypeValue;
  message: string;
  level: "INFO" | "WARN" | "ERROR";
  event: string;
  consultationId?: string;
  correlationId: string;
  tenantId?: string;
  workspaceId?: string;
  providerId?: string;
  metadata?: Record<string, unknown>;
}

export interface ConsultationRealtimeEvent {
  event:
    | "consultation.updated"
    | "consultation.retrying"
    | "consultation.completed"
    | "consultation.failed"
    | "consultation.timeout";
  consultationId: string;
  correlationId: string;
  status: ConsultationStatusValue;
  retryCount: number;
  type: ExecutionEventTypeValue;
  payload: Record<string, unknown>;
}

export interface ClassifiedProviderError {
  category: ProviderErrorCategoryValue;
  retryable: boolean;
  reason: string;
  fatal: boolean;
}

export interface WorkerIdentity {
  workerId: string;
  service: string;
}

export interface ConsultationDetailsView {
  id: string;
  correlationId: string;
  providerCode: string;
  providerId: string;
  municipalRegistration: string;
  status: ConsultationStatusValue;
  retryCount: number;
  maxRetries: number;
  queuedAt: string;
  startedAt: string | null;
  requestedAt: string;
  completedAt: string | null;
  failedAt: string | null;
  errorMessage: string | null;
  metadata: Record<string, unknown> | null;
  debts: NormalizedDebtRecord[];
  evidences?: ConsultationEvidenceRecord[];
  networkTraces?: NetworkTraceRecord[];
  portalMappings?: PortalMappingRecord[];
  replayAttempts?: ReplayAttemptRecord[];
  replayResults?: ReplayResultRecord[];
  checkpointStates?: CheckpointStateRecord[];
  pdfInterceptions?: PdfInterceptionRecord[];
  responseDiffs?: ResponseDiffRecord[];
  captchaSolverAttempts?: CaptchaSolverAttemptRecord[];
  protocolSteps?: ProtocolStepRecord[];
  events: Array<{
    id: string;
    type: ExecutionEventTypeValue;
    message: string;
    event: string;
    level: "INFO" | "WARN" | "ERROR";
    createdAt: string;
    metadata: Record<string, unknown> | null;
  }>;
}

export type OperationalOutcomeValue =
  | "SUCCESS"
  | "MANUAL_REVIEW"
  | "BLOCKED"
  | "PROVIDER_UNAVAILABLE"
  | "RETRY_LATER"
  | "PENDING";

export interface OperationBatchClientItem {
  consultationId: string;
  clientId: string | null;
  clientName: string | null;
  providerCode: string;
  municipalRegistration: string;
  status: ConsultationStatusValue;
  operationalOutcome: OperationalOutcomeValue;
  errorCode: string | null;
  errorMessage: string | null;
  reviewReason: string | null;
  hasDebts: boolean;
  hasPdf: boolean;
  sent: boolean;
  simulatedDispatch: boolean;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface OperationBatchClientsResponse {
  batchId: string;
  totals: {
    total: number;
    success: number;
    manualReview: number;
    blocked: number;
    providerUnavailable: number;
    retryLater: number;
    pending: number;
  };
  page: number;
  pageSize: number;
  items: OperationBatchClientItem[];
}
