import { Global, Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { municipalProviderBindings } from "./domains/providers/provider-bindings";
import { PrismaService } from "./services/prisma.service";
import { ExecutionEventsService } from "./services/execution-events.service";
import { ConsultationProcessor } from "./processors/consultation.processor";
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
import { DailyBatchQueueService } from "./queues/daily-batch.queue";
import { DailyBatchProcessor } from "./processors/daily-batch.processor";
import { DailyBatchScheduler } from "./schedulers/daily-batch.scheduler";
import { DailyBatchService } from "./services/daily-batch/daily-batch.service";
import { InternalApiService } from "./services/daily-batch/internal-api.service";
import { OperationNotificationService } from "./services/daily-batch/operation-notification.service";
import { EmailDispatchQueueService } from "./queues/email-dispatch.queue";
import { EmailDispatchProcessor } from "./processors/email-dispatch.processor";

@Global()
@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true, envFilePath: [".env", "../../.env"] })],
  providers: [
    PrismaService,
    ExecutionEventsService,
    ProvidersRegistry,
    ConsultationProcessor,
    ConsultationExecutionService,
    ConsultationQueueService,
    DebtNormalizationService,
    RawPayloadPersistenceService,
    DistributedLockService,
    ProviderPolicyService,
    ProviderErrorClassifierService,
    ExecutionTimeoutManagerService,
    WorkerIdentityService,
    WorkerHeartbeatService,
    StaleConsultationRecoveryService,
    RealtimePublisherService,
    ConsultationEvidencePersistenceService,
    ProviderSessionsService,
    ReverseEngineeringPersistenceService,
    CaptchaSolverPersistenceService,
    DailyBatchQueueService,
    EmailDispatchQueueService,
    DailyBatchProcessor,
    EmailDispatchProcessor,
    DailyBatchScheduler,
    DailyBatchService,
    InternalApiService,
    OperationNotificationService,
    WorkerProviderRuntimeService,
    providerRuntimeBinding,
    EvidenceCleanupService,
    ...municipalProviderBindings
  ]
})
export class WorkerModule {}
