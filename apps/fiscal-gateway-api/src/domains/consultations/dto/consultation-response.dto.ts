import { ConsultationStatusValue } from "@fiscal/shared";
import { NormalizedDebtDto } from "../../debts/dto/normalized-debt.dto";
import { ExecutionEventDto } from "../../observability/dto/execution-event.dto";
import { ConsultationEvidenceDto } from "./consultation-evidence.dto";
import {
  CheckpointStateRecord,
  NetworkTraceRecord,
  CaptchaSolverAttemptRecord,
  PdfInterceptionRecord,
  PortalMappingRecord,
  ProtocolStepRecord,
  ReplayAttemptRecord,
  ReplayResultRecord,
  ResponseDiffRecord
} from "@fiscal/shared";

export class ConsultationResponseDto {
  id!: string;
  correlationId!: string;
  tenantId!: string;
  workspaceId!: string;
  providerId!: string;
  providerCode!: string;
  municipalRegistration!: string;
  status!: ConsultationStatusValue;
  retryCount!: number;
  maxRetries!: number;
  metadata!: Record<string, unknown> | null;
  queuedAt!: string;
  startedAt!: string | null;
  requestedAt!: string;
  completedAt!: string | null;
  failedAt!: string | null;
  errorMessage!: string | null;
  debts!: NormalizedDebtDto[];
  evidences!: ConsultationEvidenceDto[];
  networkTraces!: NetworkTraceRecord[];
  portalMappings!: PortalMappingRecord[];
  replayAttempts!: ReplayAttemptRecord[];
  replayResults!: ReplayResultRecord[];
  checkpointStates!: CheckpointStateRecord[];
  pdfInterceptions!: PdfInterceptionRecord[];
  responseDiffs!: ResponseDiffRecord[];
  captchaSolverAttempts!: CaptchaSolverAttemptRecord[];
  protocolSteps!: ProtocolStepRecord[];
  events!: ExecutionEventDto[];
}
