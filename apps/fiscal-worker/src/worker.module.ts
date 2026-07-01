import { Global, Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { municipalProviderBindings } from "./domains/providers/provider-bindings";
import { PrismaService } from "./services/prisma.service";
import { ExecutionEventsService } from "./services/execution-events.service";
import { ConsultationProcessor } from "./processors/consultation.processor";
import { DailyBatchProcessor } from "./processors/daily-batch.processor";
import { ProvidersRegistry } from "./services/providers.registry";
import { ConsultationExecutionService } from "./services/execution/consultation-execution.service";
import { DebtNormalizationService } from "./services/normalization/debt-normalization.service";
import { RawPayloadPersistenceService } from "./services/persistence/raw-payload-persistence.service";
import { ConsultationQueueService } from "./services/execution/consultation-queue.service";
import { DistributedLockService } from "./services/locking/distributed-lock.service";
import { ProviderPolicyService } from "./services/policies/provider-policy.service";
import { ProviderErrorClassifierService } from "./services/policies/provider-error-classifier.service";
import { ExecutionTimeoutManagerService } from "./services/execution/execution-timeout-manager.service";
import { WorkerIdentityService } from "./services/worker-identity.service";
import { WorkerHeartbeatService } from "./services/recovery/worker-heartbeat.service";
import { StaleConsultationRecoveryService } from "./services/recovery/stale-consultation-recovery.service";
import { RealtimePublisherService } from "./services/realtime/realtime-publisher.service";
import {
  providerRuntimeBinding,
  WorkerProviderRuntimeService
} from "./services/providers/provider-runtime.service";
import { ConsultationEvidencePersistenceService } from "./services/persistence/consultation-evidence-persistence.service";
import { ProviderSessionsService } from "./services/persistence/provider-sessions.service";
import { EvidenceCleanupService } from "./services/providers/evidence-cleanup.service";
import { ReverseEngineeringPersistenceService } from "./services/persistence/reverse-engineering-persistence.service";
import { CaptchaSolverPersistenceService } from "./services/persistence/captcha-solver-persistence.service";
import { WorkerHealthServerService } from "./services/worker-health-server.service";
import { DailyBatchProcessorService } from "./services/daily-batch/daily-batch-processor.service";
import { DailyBatchSchedulerService } from "./services/daily-batch/daily-batch-scheduler.service";
import { DailyBatchScheduleService } from "./services/daily-batch/daily-batch-schedule.service";
import { DailyBatchSummaryEmailService } from "./services/daily-batch/daily-batch-summary-email.service";

@Global()
@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true, envFilePath: [".env", "../../.env"] })],
  providers: [
    PrismaService,
    ExecutionEventsService,
    ProvidersRegistry,
    ConsultationProcessor,
    DailyBatchProcessor,
    ConsultationExecutionService,
    DailyBatchProcessorService,
    DailyBatchSchedulerService,
    DailyBatchScheduleService,
    DailyBatchSummaryEmailService,
    ConsultationQueueService,
    DebtNormalizationService,
    RawPayloadPersistenceService,
    DistributedLockService,
    ProviderPolicyService,
    ProviderErrorClassifierService,
    ExecutionTimeoutManagerService,
    WorkerIdentityService,
    WorkerHeartbeatService,
    WorkerHealthServerService,
    StaleConsultationRecoveryService,
    RealtimePublisherService,
    ConsultationEvidencePersistenceService,
    ProviderSessionsService,
    ReverseEngineeringPersistenceService,
    CaptchaSolverPersistenceService,
    WorkerProviderRuntimeService,
    providerRuntimeBinding,
    EvidenceCleanupService,
    ...municipalProviderBindings
  ]
})
export class WorkerModule {}
