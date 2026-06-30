import { randomUUID } from "crypto";
import * as dns from "dns/promises";
import { promises as fs } from "fs";
import path from "path";
import { Injectable, Logger } from "@nestjs/common";
import { ConsultationStatus, PayloadType, Prisma } from "@prisma/client";
import { DailyBatchJobPayload, DAILY_BATCH_JOB, MAX_CONSULTATION_RETRIES } from "@fiscal/shared";
import { PrismaService } from "../prisma.service";
import { ConsultationQueueService } from "../execution/consultation-queue.service";
import { DistributedLockService } from "../locking/distributed-lock.service";
import { ExecutionEventsService } from "../execution-events.service";
import { DailyBatchQueueService } from "../../queues/daily-batch.queue";
import { EmailDispatchQueueService } from "../../queues/email-dispatch.queue";
import { OperationNotificationService } from "./operation-notification.service";
import { buildDailySummaryEmail } from "./operation-summary-email.util";
import { isTestClientProcessingAllowed } from "../clients/client-operational-policy.util";
import { InternalApiService } from "./internal-api.service";

type CityCode = "APARECIDA_DE_GOIANIA" | "GOIANIA";

type BatchSecurityResolution = {
  effectiveDryRun: boolean;
  overridden: boolean;
  reasons: string[];
};

type CityRuntimeStats = {
  loaded: number;
  eligible: number;
  enqueued: number;
  started: number;
  completed: number;
  requeued: number;
  pendingWindow: number;
  windowBusyRequeues: number;
  nonTerminalAtClose: number;
  consulted: number;
  noDebts: number;
  withDebts: number;
  pdfValid: number;
  sent: number;
  simulatedDispatches: number;
  blocked: number;
  ignored: number;
  errors: number;
  failed: number;
  stale: number;
  timedOut: number;
  dispatchesCreated: number;
  providerSubmissions: number;
  totalAmount: number;
};

type ProviderHealthSummary = {
  created: number;
  started: number;
  completed: number;
  consulted: number;
  failed: number;
  stale: number;
  timedOut: number;
  successRate: number;
  errorRate: number;
  staleRate: number;
  healthStatus: "HEALTHY" | "DEGRADED" | "UNAVAILABLE";
};

type CitySelectionBlock = {
  clientId: string;
  clientName: string;
  reason: string;
};

type CityRunResult = {
  cityCode: CityCode;
  providerCode: string;
  providerLabel: string;
  status: string;
  startedAt: string;
  finishedAt: string;
  fatal: boolean;
  stats: CityRuntimeStats;
  consultationIds: string[];
  executionIds: string[];
  emailDispatchIds: string[];
  providerMessageIds: string[];
  failureTypes: Record<string, number>;
  blockedTypes: Record<string, number>;
  ignoredTypes: Record<string, number>;
  blockedClients: CitySelectionBlock[];
  providerHealth: ProviderHealthSummary;
  errors: Array<Record<string, unknown>>;
  logs: Array<Record<string, unknown>>;
};

type DailyRunSummary = {
  date: string;
  dailyRunId: string;
  batchId: string;
  jobId: string;
  trigger: "scheduled" | "manual";
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  timezone: string;
  cron: string;
  status: string;
  cityOrder: CityCode[];
  cityInProgress: CityCode | null;
  sequential: boolean;
  dryRun: boolean;
  stopOnProviderFatal: boolean;
  reportPath: string;
  markdownReportPath: string;
  storageMarkdownPath: string;
  queueName: string;
  redisVersion: string;
  operationSummaryEmailSent: boolean;
  operationSummaryProviderMessageId: string | null;
  batchClosedWithNonTerminalConsultations: boolean;
  nonTerminalCount: number;
  nonTerminalByStatus: Record<string, number>;
  cities: Record<CityCode, CityRunResult | null>;
  totals: CityRuntimeStats;
  totalProcessed: number;
  totalWithDebts: number;
  totalWithoutDebts: number;
  totalSimulatedDispatches: number;
  totalEmailsQueued: number;
  totalEmailsSent: number;
  totalProviderSubmissions: number;
  totalEmailsFailed: number;
  totalEmailsSkipped: number;
  totalFailures: number;
  totalPdfsAttached: number;
  consultationIds: string[];
  executionIds: string[];
  emailDispatchIds: string[];
  providerMessageIds: string[];
  failureTypes: Record<string, number>;
  blockedTypes: Record<string, number>;
  ignoredTypes: Record<string, number>;
  providerHealth: Record<CityCode, ProviderHealthSummary | null>;
  logs: Array<Record<string, unknown>>;
};

type BatchNonTerminalClosureAudit = {
  batchClosedWithNonTerminalConsultations: boolean;
  nonTerminalCount: number;
  nonTerminalByStatus: Record<string, number>;
  nonTerminalByCity: Record<CityCode, number>;
};

const CITY_PROVIDER_MAP: Record<CityCode, { providerCode: string; providerLabel: string }> = {
  APARECIDA_DE_GOIANIA: {
    providerCode: "aparecida",
    providerLabel: "Aparecida de Goiania"
  },
  GOIANIA: {
    providerCode: "goiania",
    providerLabel: "Goiania"
  }
};

@Injectable()
export class DailyBatchService {
  private readonly logger = new Logger(DailyBatchService.name);
  private readonly failedStatuses = new Set<ConsultationStatus>([
    ConsultationStatus.FAILED,
    ConsultationStatus.TIMEOUT,
    ConsultationStatus.BLOCKED
  ]);
  private readonly terminalStatuses = new Set<ConsultationStatus>([
    ConsultationStatus.SUCCESS,
    ConsultationStatus.PARTIAL_SUCCESS,
    ConsultationStatus.FAILED,
    ConsultationStatus.TIMEOUT,
    ConsultationStatus.BLOCKED
  ]);
  private readonly activeConsultationStatuses = new Set<ConsultationStatus>([
    ConsultationStatus.QUEUED,
    ConsultationStatus.PROCESSING,
    ConsultationStatus.RETRYING,
    ConsultationStatus.WAITING_FOR_MANUAL_CAPTCHA
  ]);

  constructor(
    private readonly prisma: PrismaService,
    private readonly consultationQueue: ConsultationQueueService,
    private readonly distributedLock: DistributedLockService,
    private readonly executionEvents: ExecutionEventsService,
    private readonly dailyBatchQueue: DailyBatchQueueService,
    private readonly emailDispatchQueue: EmailDispatchQueueService,
    private readonly notifications: OperationNotificationService,
    private readonly internalApi: InternalApiService
  ) {}

  async run(payload: DailyBatchJobPayload) {
    if (payload.trigger === "scheduled" && !this.readBoolean("DAILY_BATCH_ENABLED", false)) {
      await this.writeSchedulerStatus("disabled");
      return {
        skipped: true,
        reason: "DAILY_BATCH_DISABLED",
        batchId: null,
        dateKey: payload.requestedDate ?? null
      };
    }

    const timezone = process.env.DAILY_BATCH_TIMEZONE ?? "America/Sao_Paulo";
    const cron = process.env.DAILY_BATCH_CRON ?? "0 10 * * *";
    const dateKey = payload.requestedDate ?? this.dateKey(timezone);
    const dailyRunId = dateKey;
    const batchId = `${dailyRunId}-${randomUUID().slice(0, 8)}`;
    const startedAt = new Date();
    const lockKey = `lock:${DAILY_BATCH_JOB}:${dateKey}`;
    const lockToken = randomUUID();
    const cityOrder = this.resolveCityOrder(payload.cityOrder);
    const queueName = process.env.DAILY_BATCH_QUEUE_NAME ?? "daily-tax-batch";
    const redisVersion = await this.notifications.inspectRedisVersion().catch(() => "unknown");
    const security = this.resolveBatchSecurity(payload);
    const scheduleTiming = payload.trigger === "scheduled"
      ? this.evaluateScheduledTiming({
          startedAt,
          dateKey,
          timezone,
          cron
        })
      : null;

    await this.writeSchedulerStatus("checking", {
      dailyRunId,
      cityOrder,
      cityInProgress: null,
      dryRunEffective: security.effectiveDryRun
    });

    const lockAcquired = await this.distributedLock.acquire(lockKey, lockToken, 1000 * 60 * 60 * 2);
    if (!lockAcquired) {
      await this.writeSchedulerStatus("skipped_already_running", {
        dailyRunId,
        cityOrder,
        cityInProgress: null
      });
      return {
        skipped: true,
        reason: "SKIPPED_ALREADY_RUNNING",
        batchId,
        dateKey
      };
    }

    try {
      if (!payload.force && (await this.hasCompletedBatch(dateKey))) {
        await this.writeSchedulerStatus("skipped_already_completed", {
          dailyRunId,
          cityOrder,
          cityInProgress: null
        });
        return {
          skipped: true,
          reason: "SKIPPED_ALREADY_COMPLETED",
          batchId,
          dateKey
        };
      }

      const storageRunDir = path.resolve(process.cwd(), "storage", "reports", "daily", dateKey, batchId);
      const docsRunDir = path.resolve(process.cwd(), "docs", "release", "daily");
      await fs.mkdir(storageRunDir, { recursive: true });
      await fs.mkdir(docsRunDir, { recursive: true });

      const reportPath = path.join(storageRunDir, "daily-municipal-validation-summary.json");
      const storageMarkdownPath = path.join(storageRunDir, "daily-municipal-validation-summary.md");
      const markdownReportPath = path.join(docsRunDir, `RELATORIO_DIARIO_TAXAS_${dateKey}.md`);

      const cities: Record<CityCode, CityRunResult | null> = {
        APARECIDA_DE_GOIANIA: null,
        GOIANIA: null
      };
      const logs: Array<Record<string, unknown>> = [];

      const appendLog = (event: string, data?: Record<string, unknown>) => {
        logs.push({
          event,
          at: new Date().toISOString(),
          ...(data ?? {})
        });
      };

      appendLog("DAILY_RUN_STARTED", {
        dailyRunId,
        cityOrder,
        trigger: payload.trigger,
        dryRunEffective: security.effectiveDryRun
      });

      if (security.overridden) {
        appendLog("SECURITY_PAYLOAD_OVERRIDDEN_BY_ENV", {
          reasons: security.reasons,
          payloadDryRun: payload.dryRun ?? null,
          effectiveDryRun: security.effectiveDryRun
        });
      }

      if (scheduleTiming?.outsideWindow) {
        appendLog("SCHEDULE_STARTED_OUTSIDE_ACCEPTED_WINDOW", {
          expectedLocalTime: scheduleTiming.expectedLocalTime,
          startedAtLocal: scheduleTiming.startedAtLocal,
          acceptedWindow: scheduleTiming.acceptedWindow,
          lateByMinutes: scheduleTiming.lateByMinutes
        });
      }

      if (scheduleTiming?.skipLateRun) {
        appendLog("SCHEDULE_MISSED_AND_PROCESSED_LATE", {
          expectedLocalTime: scheduleTiming.expectedLocalTime,
          startedAtLocal: scheduleTiming.startedAtLocal,
          acceptedWindow: scheduleTiming.acceptedWindow,
          lateByMinutes: scheduleTiming.lateByMinutes
        });
        await this.writeSchedulerStatus("skipped_late_scheduled_run", {
          dailyRunId,
          cityOrder,
          cityInProgress: null,
          dryRunEffective: security.effectiveDryRun,
          lastStatus: "SCHEDULE_MISSED_AND_PROCESSED_LATE"
        });
        return {
          skipped: true,
          reason: "SCHEDULE_MISSED_AND_PROCESSED_LATE",
          batchId,
          dateKey
        };
      }

      await this.writeSchedulerStatus("running", {
        dailyRunId,
        cityOrder,
        cityInProgress: cityOrder[0] ?? null,
        dryRunEffective: security.effectiveDryRun
      });

      for (const cityCode of cityOrder) {
        appendLog("CITY_RUN_STARTED", { cityCode });
        const result = await this.runCity({
          cityCode,
          dateKey,
          batchId,
          dailyRunId,
          dryRun: security.effectiveDryRun,
          trigger: payload.trigger
        });
        cities[cityCode] = result;
        appendLog("CITY_RUN_COMPLETED", {
          cityCode,
          status: result.status,
          fatal: result.fatal
        });

        const nextCity = cityOrder[cityOrder.indexOf(cityCode) + 1] ?? null;
        await this.writeSchedulerStatus("running", {
          dailyRunId,
          cityOrder,
          cityInProgress: nextCity,
          dryRunEffective: security.effectiveDryRun
        });

        if (result.fatal && this.readBoolean("DAILY_BATCH_STOP_ON_PROVIDER_FATAL", false)) {
          appendLog("DAILY_RUN_FAILED", {
            cityCode,
            reason: `${cityCode}_FATAL_PROVIDER_ERROR`
          });
          break;
        }
      }

      const finishedAt = new Date();
      const batchClosureAudit = await this.closeResidualBatchConsultations(batchId);
      if (batchClosureAudit.batchClosedWithNonTerminalConsultations) {
        appendLog("BATCH_NON_TERMINAL_CONSULTATIONS_NORMALIZED", {
          nonTerminalCount: batchClosureAudit.nonTerminalCount,
          nonTerminalByStatus: batchClosureAudit.nonTerminalByStatus
        });
      }
      await this.refreshCityResultsFromDatabase(cities, batchClosureAudit.nonTerminalByCity);
      const totals = this.aggregateCityStats(cities);
      const blockedTypes = this.mergeReasonCounters(cities, "blockedTypes");
      const failureTypes = this.mergeReasonCounters(cities, "failureTypes");
      const ignoredTypes = this.mergeReasonCounters(cities, "ignoredTypes");
      const providerHealth = this.collectProviderHealth(cities);
      const consultationIds = this.collectArray(cities, "consultationIds");
      const executionIds = this.collectArray(cities, "executionIds");
      const emailDispatchIds = this.collectArray(cities, "emailDispatchIds");
      const providerMessageIds = this.collectArray(cities, "providerMessageIds");
      const cityStatuses = cityOrder
        .map((cityCode) => cities[cityCode]?.status)
        .filter((value): value is string => typeof value === "string");
      const hasFatal = cityOrder.some((cityCode) => cities[cityCode]?.fatal === true);
      const hasFailures =
        hasFatal
        || totals.errors > 0
        || cityStatuses.some((status) => status === "COMPLETED_WITH_FAILURES");
      const status = hasFatal ? "FAILED" : hasFailures ? "COMPLETED_WITH_FAILURES" : "COMPLETED";

      const summary: DailyRunSummary = {
        date: dateKey,
        dailyRunId,
        batchId,
        jobId: payload.trigger === "manual" ? "daily-municipal-validation-manual" : (process.env.DAILY_BATCH_JOB_ID ?? DAILY_BATCH_JOB),
        trigger: payload.trigger,
        startedAt: startedAt.toISOString(),
        finishedAt: finishedAt.toISOString(),
        durationMs: finishedAt.getTime() - startedAt.getTime(),
        timezone,
        cron,
        status,
        cityOrder,
        cityInProgress: null,
        sequential: this.readBoolean("DAILY_BATCH_SEQUENTIAL", true),
        dryRun: security.effectiveDryRun,
        stopOnProviderFatal: this.readBoolean("DAILY_BATCH_STOP_ON_PROVIDER_FATAL", false),
        reportPath,
        markdownReportPath,
        storageMarkdownPath,
        queueName,
        redisVersion,
        operationSummaryEmailSent: false,
        operationSummaryProviderMessageId: null,
        batchClosedWithNonTerminalConsultations: batchClosureAudit.batchClosedWithNonTerminalConsultations,
        nonTerminalCount: batchClosureAudit.nonTerminalCount,
        nonTerminalByStatus: batchClosureAudit.nonTerminalByStatus,
        cities,
        totals,
        totalProcessed: totals.consulted,
        totalWithDebts: totals.withDebts,
        totalWithoutDebts: totals.noDebts,
        totalSimulatedDispatches: totals.simulatedDispatches,
        totalEmailsQueued: totals.dispatchesCreated,
        totalEmailsSent: totals.sent,
        totalProviderSubmissions: totals.providerSubmissions,
        totalEmailsFailed: totals.errors,
        totalEmailsSkipped: totals.ignored,
        totalFailures: totals.errors,
        totalPdfsAttached: totals.pdfValid,
        consultationIds,
        executionIds,
        emailDispatchIds,
        providerMessageIds,
        failureTypes,
        blockedTypes,
        ignoredTypes,
        providerHealth,
        logs: [...logs, ...this.collectLogs(cities)]
      };

      await this.writeSummaryFiles(summary);
      await this.writeCompletionMarker(dateKey, batchId, status);

      const dailySummaryEmail = buildDailySummaryEmail({
        date: dateKey,
        globalStatus: status,
        executionOrder: cityOrder,
        reportPath: markdownReportPath,
        municipalities: [cities.APARECIDA_DE_GOIANIA, cities.GOIANIA],
        expectedTotals: {
          eligible: totals.eligible,
          consulted: totals.consulted,
          sent: totals.sent,
          errors: totals.errors
        }
      });

      for (const warning of dailySummaryEmail.summary.warnings) {
        this.logger.warn(`DAILY_SUMMARY_TOTAL_MISMATCH ${warning}`);
      }

      const summaryEmail = await this.notifications.sendSummary({
        subject: dailySummaryEmail.subject,
        bodyText: dailySummaryEmail.bodyText,
        bodyHtml: dailySummaryEmail.bodyHtml
      });

      summary.operationSummaryEmailSent = summaryEmail.sent;
      summary.operationSummaryProviderMessageId = summaryEmail.providerMessageId ?? null;
      summary.logs.push({
        event: "DAILY_RUN_COMPLETED",
        at: new Date().toISOString(),
        status
      });

      await this.writeSummaryFiles(summary);
      await this.writeSchedulerStatus(status.toLowerCase(), {
        dailyRunId,
        cityOrder,
        cityInProgress: null,
        lastExecutionAt: summary.finishedAt,
        latestReportPath: markdownReportPath,
        lastStatus: status,
        dryRunEffective: security.effectiveDryRun
      });

      return summary;
    } catch (error) {
      await this.writeSchedulerStatus("failed", {
        dailyRunId,
        cityOrder,
        cityInProgress: null
      });
      await this.notifications.sendAlert({
        code: this.classifyInfraAlertCode(error instanceof Error ? error.message : "DAILY_BATCH_FAILED"),
        environment: process.env.NODE_ENV ?? "development",
        batchId,
        error: error instanceof Error ? error.message : "DAILY_BATCH_FAILED",
        recommendedAction: "Verificar worker, Redis, banco e providers",
        provider: null,
        clientMasked: null,
        consultationId: null,
        logPath: null,
        reportPath: null
      });
      throw error;
    } finally {
      await this.distributedLock.release(lockKey, lockToken);
    }
  }

  async writeSchedulerStatus(status: string, metadata?: Record<string, unknown>) {
    const counts = await this.dailyBatchQueue.counts().catch(() => ({ waiting: 0, failed: 0, completed: 0 }));
    const emailCounts = await this.emailDispatchQueue.counts().catch(() => ({ waiting: 0, failed: 0, completed: 0 }));
    const root = path.resolve(process.cwd(), "storage", "reports", "daily");
    await fs.mkdir(root, { recursive: true });
    const nextExecutionAt = await this.nextExecutionAt(
      process.env.DAILY_BATCH_CRON ?? "0 10 * * *",
      process.env.DAILY_BATCH_TIMEZONE ?? "America/Sao_Paulo"
    );
    const redisVersion = await this.notifications.inspectRedisVersion().catch(() => "unknown");
    await fs.writeFile(
      path.join(root, "scheduler-status.json"),
      JSON.stringify(
        {
          status,
          queueName: process.env.DAILY_BATCH_QUEUE_NAME ?? "daily-tax-batch",
          nextExecutionAt,
          waitingJobs: counts.waiting,
          failedJobs: counts.failed,
          completedJobs: counts.completed,
          emailWaitingJobs: emailCounts.waiting,
          emailFailedJobs: emailCounts.failed,
          emailCompletedJobs: emailCounts.completed,
          dryRunEffective: this.readBoolean("DAILY_BATCH_DRY_RUN", true),
          redisVersion,
          updatedAt: new Date().toISOString(),
          ...(metadata ?? {})
        },
        null,
        2
      )
    );
  }

  private async runCity(input: {
    cityCode: CityCode;
    dateKey: string;
    batchId: string;
    dailyRunId: string;
    trigger: "scheduled" | "manual";
    dryRun: boolean;
  }): Promise<CityRunResult> {
    const { providerCode, providerLabel } = CITY_PROVIDER_MAP[input.cityCode];
    const startedAt = new Date();
    const selection = await this.selectEligibleAccounts(providerCode, input.dateKey);
    const stats = this.createEmptyStats();
    const blockedTypes = this.reduceReasons(selection.blockedClients.map((item) => item.reason));
    stats.loaded = selection.loadedCount;
    stats.blocked += selection.blockedClients.length;
    stats.eligible = selection.accounts.length;

    const result: CityRunResult = {
      cityCode: input.cityCode,
      providerCode,
      providerLabel,
      status: "RUNNING",
      startedAt: startedAt.toISOString(),
      finishedAt: startedAt.toISOString(),
      fatal: false,
      stats,
      consultationIds: [],
      executionIds: [],
      emailDispatchIds: [],
      providerMessageIds: [],
      failureTypes: {},
      blockedTypes,
      ignoredTypes: {},
      blockedClients: selection.blockedClients,
      providerHealth: this.createProviderHealthSummary(this.createEmptyStats()),
      errors: [],
      logs: [
        {
          event: "CITY_RUN_STARTED",
          at: startedAt.toISOString(),
          cityCode: input.cityCode,
          providerCode
        }
      ]
    };
    let finalizedConsultations: Array<{
      id: string;
      tenantId: string;
      workspaceId: string;
      providerId: string;
      status: ConsultationStatus;
      startedAt: Date | null;
      completedAt: Date | null;
      failedAt: Date | null;
      errorMessage: string | null;
      normalizedDebts: Array<{ totalAmount: Prisma.Decimal }>;
      emailDispatches: Array<{
        id: string;
        providerMessageId: string | null;
        attachments: Array<{ mimeType: string }>;
        metadata: Prisma.JsonValue | null;
      }>;
    }> = [];

    try {
      if (selection.accounts.length === 0) {
        result.status = selection.blockedClients.length > 0 ? "COMPLETED_WITH_FAILURES" : "COMPLETED";
        result.finishedAt = new Date().toISOString();
        result.logs.push({
          event: "CITY_RUN_SKIPPED_NO_ELIGIBLE_ACCOUNTS",
          at: result.finishedAt,
          blockedCount: selection.blockedClients.length
        });
        return result;
      }

      await this.assertCityPreflight(input.cityCode);

      const consultationContext = new Map<string, {
        clientId: string;
        clientProviderAccountId: string;
      }>();
      let providerFailureStreak = 0;

      for (const account of selection.accounts) {
        const consultation = await this.prisma.consultation.create({
          data: {
            tenantId: account.tenantId,
            workspaceId: account.workspaceId,
            providerId: account.providerId,
            correlationId: randomUUID(),
            municipalRegistration: account.municipalRegistration,
            status: ConsultationStatus.QUEUED,
            maxRetries: MAX_CONSULTATION_RETRIES,
            metadata: {
              trigger: input.trigger,
              batchId: input.batchId,
              dailyRunId: input.dailyRunId,
              cityCode: input.cityCode,
              providerCode,
              referenceDate: input.dateKey,
              dryRun: input.dryRun,
              dailyBatch: {
                batchId: input.batchId,
                dailyRunId: input.dailyRunId,
                cityCode: input.cityCode
              }
            } as Prisma.InputJsonValue
          }
        });

        await this.prisma.rawPayload.create({
          data: {
            consultationId: consultation.id,
            tenantId: account.tenantId,
            providerId: account.providerId,
            payloadType: PayloadType.REQUEST,
            checksum: consultation.id,
            payloadJson: {
              batchId: input.batchId,
              dailyRunId: input.dailyRunId,
              cityCode: input.cityCode,
              providerCode,
              clientId: account.clientId,
              providerAccountId: account.id,
              municipalRegistration: account.municipalRegistration
            } as Prisma.InputJsonValue
          }
        });

        await this.consultationQueue.enqueueConsultation({
          consultationId: consultation.id,
          tenantId: account.tenantId,
          workspaceId: account.workspaceId,
          providerId: account.providerId,
          providerCode,
          correlationId: consultation.correlationId,
          municipalRegistration: account.municipalRegistration,
          attempt: 0
        });

        consultationContext.set(consultation.id, {
          clientId: account.clientId,
          clientProviderAccountId: account.id
        });
        result.consultationIds.push(consultation.id);
        result.executionIds.push(consultation.id);
        result.logs.push({
          event: "CLIENT_CONSULTATION_STARTED",
          at: new Date().toISOString(),
          consultationId: consultation.id,
          clientId: account.clientId
        });
      }

      const terminalWait = await this.waitForTerminal(input.cityCode, result.consultationIds)
        ?? { timedOut: false, normalizedCount: 0 };

      const consultations = result.consultationIds.length
        ? await this.prisma.consultation.findMany({
            where: {
              id: {
                in: result.consultationIds
              }
            },
            include: {
              provider: true,
              normalizedDebts: true,
              emailDispatches: {
                include: {
                  attachments: true
                },
                orderBy: {
                  createdAt: "desc"
                }
              }
            }
          })
        : [];
      finalizedConsultations = consultations;
      this.reconcileConsultationStats(stats, consultations);

      for (const consultation of consultations) {
        const context = consultationContext.get(consultation.id);
        if (this.failedStatuses.has(consultation.status)) {
          const errorMessage = consultation.errorMessage ?? "CONSULTATION_FAILED";
          stats.errors += 1;
          providerFailureStreak = this.countsTowardProviderFailureStreak(errorMessage)
            ? providerFailureStreak + 1
            : 0;
          result.errors.push({
            consultationId: consultation.id,
            status: consultation.status,
            errorMessage
          });
          this.bumpCounter(result.failureTypes, errorMessage);
          result.logs.push({
            event: "CLIENT_BLOCKED",
            at: new Date().toISOString(),
            consultationId: consultation.id,
            reason: errorMessage
          });
          this.assertOperationalThresholds(result, stats, providerFailureStreak);
          continue;
        }

        const debts = consultation.normalizedDebts;
        if (!debts.length) {
          stats.noDebts += 1;
          providerFailureStreak = 0;
          result.logs.push({
            event: "CLIENT_NO_DEBTS",
            at: new Date().toISOString(),
            consultationId: consultation.id
          });
          this.assertOperationalThresholds(result, stats, providerFailureStreak);
          continue;
        }

        stats.withDebts += 1;
        stats.totalAmount += debts.reduce((sum, item) => sum + Number(item.totalAmount), 0);
        result.logs.push({
          event: "CLIENT_DEBTS_FOUND",
          at: new Date().toISOString(),
          consultationId: consultation.id,
          debtsCount: debts.length
        });

        if (!context) {
          stats.errors += 1;
          providerFailureStreak += 1;
          this.bumpCounter(result.failureTypes, "CITY_CONTEXT_MISSING");
          this.assertOperationalThresholds(result, stats, providerFailureStreak);
          continue;
        }

        const duplicateToday = await this.hasDispatchCreatedToday({
          tenantId: consultation.tenantId,
          workspaceId: consultation.workspaceId,
          clientId: context.clientId,
          providerId: consultation.providerId,
          clientProviderAccountId: context.clientProviderAccountId,
          dateKey: input.dateKey
        });

        if (duplicateToday) {
          stats.ignored += 1;
          providerFailureStreak = 0;
          this.bumpCounter(result.ignoredTypes, "ALREADY_SENT_TODAY");
          result.logs.push({
            event: "CLIENT_IGNORED",
            at: new Date().toISOString(),
            consultationId: consultation.id,
            reason: "ALREADY_SENT_TODAY"
          });
          this.assertOperationalThresholds(result, stats, providerFailureStreak);
          continue;
        }

        if (input.dryRun) {
          const simulation: {
            reason?: string | null;
            simulation?: {
              attachmentCount?: number;
              attachmentPayloadValidated?: boolean;
              attachmentDeliveryValidated?: boolean;
              providerSubmissionAttempted?: boolean;
            };
          } = await this.internalApi.post<{
            reason?: string | null;
            simulation?: {
              attachmentCount?: number;
              attachmentPayloadValidated?: boolean;
              attachmentDeliveryValidated?: boolean;
              providerSubmissionAttempted?: boolean;
            };
          }>(`/api/v1/internal/email-dispatch/consultations/${consultation.id}/send-tax-email`, {
            tenantId: consultation.tenantId,
            workspaceId: consultation.workspaceId,
            dryRun: true,
            trigger: "daily-batch"
          }).catch((error): {
            reason: string;
          } => ({
            reason: error instanceof Error ? error.message : "EMAIL_DISPATCH_SIMULATION_FAILED"
          }));

          const simulationReason = String(simulation.reason ?? "");
          if (simulationReason.startsWith("BLOCKED_") || simulationReason === "ALREADY_SENT_TODAY") {
            stats.ignored += 1;
            providerFailureStreak = 0;
            this.bumpCounter(result.ignoredTypes, simulationReason);
            result.logs.push({
              event: "CLIENT_IGNORED",
              at: new Date().toISOString(),
              consultationId: consultation.id,
              reason: simulationReason
            });
            this.assertOperationalThresholds(result, stats, providerFailureStreak);
            continue;
          }

          if (simulationReason && simulationReason !== "SIMULATED_EMAIL_DISPATCH") {
            stats.errors += 1;
            providerFailureStreak = this.countsTowardProviderFailureStreak(simulationReason)
              ? providerFailureStreak + 1
              : 0;
            this.bumpCounter(result.failureTypes, simulationReason);
            result.logs.push({
              event: "EMAIL_PROVIDER_FAILED",
              at: new Date().toISOString(),
              consultationId: consultation.id,
              reason: simulationReason
            });
            this.assertOperationalThresholds(result, stats, providerFailureStreak);
            continue;
          }

          providerFailureStreak = 0;
          stats.simulatedDispatches += 1;
          const attachmentCount = Number(simulation.simulation?.attachmentCount ?? 0);
          const attachmentValidated =
            simulation.simulation?.attachmentPayloadValidated === true
            || simulation.simulation?.attachmentDeliveryValidated === true;
          if (attachmentCount > 0 && attachmentValidated) {
            stats.pdfValid += 1;
            result.logs.push({
              event: "PDF_CAPTURED",
              at: new Date().toISOString(),
              consultationId: consultation.id,
              dispatchId: null
            });
          }
          if (simulation.simulation?.providerSubmissionAttempted === true) {
            stats.providerSubmissions += 1;
          }
          result.logs.push({
            event: "SIMULATED_EMAIL_DISPATCH",
            at: new Date().toISOString(),
            consultationId: consultation.id
          });
          this.assertOperationalThresholds(result, stats, providerFailureStreak);
          continue;
        }

        const emailJob = await this.emailDispatchQueue.enqueueSendTaxEmail({
          consultationId: consultation.id,
          tenantId: consultation.tenantId,
          workspaceId: consultation.workspaceId,
          trigger: "daily-batch",
          dryRun: false,
          batchId: input.batchId,
          cityCode: input.cityCode,
          dailyRunId: input.dailyRunId,
          referenceDate: input.dateKey
        });

        const emailJobResult = await this.emailDispatchQueue.waitForCompletion(String(emailJob.id), 120000)
          .catch((error) => ({
            status: "EMAIL_DISPATCH_FAILED",
            result: {
              sent: false,
              skipped: false,
              reason: error instanceof Error ? error.message : "EMAIL_DISPATCH_FAILED"
            }
          })) as {
            status: string;
            result?: Record<string, unknown>;
          };

        const dispatchAfter = await this.prisma.emailDispatch.findFirst({
          where: {
            consultationId: consultation.id
          },
          include: {
            attachments: true
          },
          orderBy: {
            createdAt: "desc"
          }
        });

        if (dispatchAfter?.id) {
          result.emailDispatchIds.push(dispatchAfter.id);
          stats.dispatchesCreated += 1;
        }

        const attachmentsValid = dispatchAfter?.attachments.some((item) => item.mimeType === "application/pdf") ?? false;
        const attachmentValidated =
          ((dispatchAfter?.metadata as Record<string, unknown> | null)?.attachmentPayloadValidated === true)
          || ((dispatchAfter?.metadata as Record<string, unknown> | null)?.attachmentDeliveryValidated === true);

        if (attachmentsValid && attachmentValidated) {
          stats.pdfValid += 1;
          result.logs.push({
            event: "PDF_CAPTURED",
            at: new Date().toISOString(),
            consultationId: consultation.id,
            dispatchId: dispatchAfter?.id ?? null
          });
        }

        const providerMessageId = dispatchAfter?.providerMessageId?.trim() || null;
        if (providerMessageId) {
          result.providerMessageIds.push(providerMessageId);
          stats.providerSubmissions += 1;
        }

        const sendReason = String(emailJobResult.result?.reason ?? "");
        if (dispatchAfter?.id) {
          result.logs.push({
            event: "EMAIL_DISPATCH_CREATED",
            at: new Date().toISOString(),
            consultationId: consultation.id,
            dispatchId: dispatchAfter.id
          });
        }

        if (providerMessageId) {
          providerFailureStreak = 0;
          result.logs.push({
            event: "EMAIL_PROVIDER_SENT",
            at: new Date().toISOString(),
            consultationId: consultation.id,
            dispatchId: dispatchAfter?.id ?? null,
            providerMessageId
          });
          stats.sent += 1;
          this.assertOperationalThresholds(result, stats, providerFailureStreak);
          continue;
        }

        if (sendReason.startsWith("BLOCKED_") || sendReason === "ALREADY_SENT_TODAY") {
          stats.ignored += 1;
          providerFailureStreak = 0;
          this.bumpCounter(result.ignoredTypes, sendReason);
          result.logs.push({
            event: "CLIENT_IGNORED",
            at: new Date().toISOString(),
            consultationId: consultation.id,
            reason: sendReason
          });
          this.assertOperationalThresholds(result, stats, providerFailureStreak);
          continue;
        }

        stats.errors += 1;
        providerFailureStreak = this.countsTowardProviderFailureStreak(sendReason || "EMAIL_PROVIDER_FAILED")
          ? providerFailureStreak + 1
          : 0;
        this.bumpCounter(result.failureTypes, sendReason || "EMAIL_PROVIDER_FAILED");
        result.logs.push({
          event: "EMAIL_PROVIDER_FAILED",
          at: new Date().toISOString(),
          consultationId: consultation.id,
          reason: sendReason || "EMAIL_PROVIDER_FAILED"
        });
        this.assertOperationalThresholds(result, stats, providerFailureStreak);
      }

      if (terminalWait.timedOut) {
        result.fatal = false;
        result.status = "COMPLETED_WITH_FAILURES";
        result.logs.push({
          event: "TIMEOUT_OPERATIONAL_BATCH_CLOSED",
          at: new Date().toISOString(),
          normalizedCount: terminalWait.normalizedCount
        });
      } else {
        result.status = stats.errors > 0 ? "COMPLETED_WITH_FAILURES" : "COMPLETED";
      }
      result.finishedAt = new Date().toISOString();
      result.providerHealth = this.createProviderHealthSummary(stats);
      return result;
    } catch (error) {
      if (finalizedConsultations.length) {
        this.reconcileConsultationStats(stats, finalizedConsultations);
      }
      result.fatal = true;
      result.status = this.classifyCityRunFatalStatus(input.cityCode, error);
      result.finishedAt = new Date().toISOString();
      stats.errors += 1;
      this.bumpCounter(result.failureTypes, this.describeCityFailure(error, result.status));
      this.bumpCounter(result.failureTypes, result.status);
      result.providerHealth = this.createProviderHealthSummary(stats);
      const fatalError = {
        cityCode: input.cityCode,
        errorCode: result.status,
        errorMessage:
          result.status === "APARECIDA_BOOTSTRAP_HTTP_503"
            ? "Portal de Aparecida indisponivel no momento da execucao"
            : (error instanceof Error ? error.message : "CITY_RUN_FAILED"),
        error: error instanceof Error ? error.message : "CITY_RUN_FAILED",
        providerUnavailable: this.isProviderUnavailableStatus(result.status),
        affectedClients: selection.accounts.length
      };
      result.errors.push(fatalError);
      result.logs.push({
        event: "CITY_RUN_FATAL",
        at: result.finishedAt,
        ...fatalError
      });
      return result;
    }
  }

  private async selectEligibleAccounts(providerCode: string, dateKey: string) {
    const takeLimit = this.readClientLimit("DAILY_BATCH_MAX_CLIENTS_PER_CITY", "DAILY_BATCH_MAX_CLIENTS");
    const accounts = await this.prisma.clientProviderAccount.findMany({
      where: {
        status: "ACTIVE",
        provider: {
          status: "ACTIVE",
          code: providerCode
        },
        client: {
          status: "ACTIVE",
        }
      },
      include: {
        provider: true,
        client: {
          include: {
            contacts: {
              where: {
                isActive: true
              },
              orderBy: [
                { isPrimary: "desc" },
                { isBilling: "desc" },
                { createdAt: "asc" }
              ]
            }
          }
        }
      },
      ...(takeLimit ? { take: takeLimit } : {})
    });

    const registrations = [...new Set(accounts.map((item) => item.municipalRegistration))];
    const todayRange = this.dayRange(dateKey, process.env.DAILY_BATCH_TIMEZONE ?? "America/Sao_Paulo");

    const [inFlight, alreadyDispatched] = await Promise.all([
      registrations.length
        ? this.prisma.consultation.findMany({
            where: {
              providerId: {
                in: [...new Set(accounts.map((item) => item.providerId))]
              },
              municipalRegistration: {
                in: registrations
              },
              status: {
                in: [...this.activeConsultationStatuses]
              }
            },
            select: {
              id: true,
              providerId: true,
              municipalRegistration: true,
              status: true,
              assignedWorkerId: true,
              lockExpiresAt: true,
              lastHeartbeatAt: true,
              timeoutAt: true,
              updatedAt: true
            }
          })
        : Promise.resolve([]),
      accounts.length
        ? this.prisma.emailDispatch.findMany({
            where: {
              clientProviderAccountId: {
                in: accounts.map((item) => item.id)
              },
              createdAt: {
                gte: todayRange.start,
                lt: todayRange.end
              },
              status: {
                in: ["READY", "DRY_RUN", "SENDING", "ACCEPTED", "DELIVERED", "OPENED"]
              }
            },
            select: {
              clientProviderAccountId: true
            }
          })
        : Promise.resolve([])
    ]);

    const inFlightKeys = new Set(
      inFlight
        .filter((item) => this.isActiveConsultationFresh(item, providerCode))
        .map((item) => `${item.providerId}:${this.normalizeMunicipalRegistration(item.municipalRegistration)}`)
    );
    const alreadyDispatchedIds = new Set(
      alreadyDispatched
        .map((item) => item.clientProviderAccountId)
        .filter((value): value is string => typeof value === "string" && value.length > 0)
    );

    const eligible: typeof accounts = [];
    const blockedClients: CitySelectionBlock[] = [];
    const seenNormalizedRegistrations = new Set<string>();

    for (const account of accounts) {
      const normalizedRegistration = this.normalizeMunicipalRegistration(account.municipalRegistration);
      const contact = account.client.contacts.find((item) =>
        item.isActive
        && item.isBilling
        && ((item.metadata as Record<string, unknown> | null)?.receivesTaxEmails) !== false
        && this.isValidEmail(item.email)
      ) ?? account.client.contacts.find((item) => item.isActive && this.isValidEmail(item.email));

      let reason: string | null = null;
      if (!normalizedRegistration) {
        reason = "BLOCKED_PROVIDER_REGISTRATION_MISSING";
      } else if (!contact) {
        reason = "BLOCKED_EMAIL_RECIPIENT_INVALID";
      } else if (account.client.isTest && !isTestClientProcessingAllowed()) {
        reason = "BLOCKED_CLIENT_OPERATIONAL_POLICY";
      } else if (account.client.processingBlocked) {
        reason = "BLOCKED_CLIENT_OPERATIONAL_POLICY";
      } else if (alreadyDispatchedIds.has(account.id)) {
        reason = "ALREADY_SENT_TODAY";
      } else if (seenNormalizedRegistrations.has(normalizedRegistration)) {
        reason = "DUPLICATED_PROVIDER_ACCOUNT_NORMALIZED_REGISTRATION";
      } else if (inFlightKeys.has(`${account.providerId}:${normalizedRegistration}`)) {
        reason = "CONSULTATION_ALREADY_RUNNING";
      }

      if (reason) {
        blockedClients.push({
          clientId: account.clientId,
          clientName: account.client.name,
          reason
        });
        continue;
      }

      seenNormalizedRegistrations.add(normalizedRegistration);
      eligible.push(account);
    }

    return {
      loadedCount: accounts.length,
      accounts: eligible,
      blockedClients
    };
  }

  private async hasDispatchCreatedToday(input: {
    tenantId: string;
    workspaceId: string;
    clientId: string;
    providerId: string;
    clientProviderAccountId: string;
    dateKey: string;
  }) {
    const range = this.dayRange(input.dateKey, process.env.DAILY_BATCH_TIMEZONE ?? "America/Sao_Paulo");
    const existing = await this.prisma.emailDispatch.findFirst({
      where: {
        tenantId: input.tenantId,
        workspaceId: input.workspaceId,
        clientId: input.clientId,
        providerId: input.providerId,
        clientProviderAccountId: input.clientProviderAccountId,
        createdAt: {
          gte: range.start,
          lt: range.end
        },
        status: {
          in: ["READY", "DRY_RUN", "SENDING", "ACCEPTED", "DELIVERED", "OPENED"]
        }
      },
      select: {
        id: true
      }
    });

    return Boolean(existing);
  }

  private async hasCompletedBatch(dateKey: string) {
    const markerPath = path.resolve(process.cwd(), "storage", "reports", "daily", dateKey, "completed.json");
    try {
      await fs.access(markerPath);
      return true;
    } catch {
      return false;
    }
  }

  private async writeCompletionMarker(dateKey: string, batchId: string, status: string) {
    const dir = path.resolve(process.cwd(), "storage", "reports", "daily", dateKey);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(
      path.join(dir, "completed.json"),
      JSON.stringify({ dateKey, batchId, status, completedAt: new Date().toISOString() }, null, 2)
    );
  }

  private async writeSummaryFiles(summary: DailyRunSummary) {
    await fs.writeFile(summary.reportPath, JSON.stringify(summary, null, 2));
    const markdown = this.renderMarkdownReport(summary);
    await fs.writeFile(summary.storageMarkdownPath, markdown);
    await fs.writeFile(summary.markdownReportPath, markdown);
  }

  private renderMarkdownReport(summary: DailyRunSummary) {
    const citySections = summary.cityOrder.map((cityCode) => {
      const city = summary.cities[cityCode];
      if (!city) {
        return `## ${cityCode}\n\nNao executado.\n`;
      }

      return [
        `## ${city.providerLabel}`,
        "",
        `- status: ${city.status}`,
        `- inicio: ${city.startedAt}`,
        `- fim: ${city.finishedAt}`,
        `- carregados: ${city.stats.loaded}`,
        `- elegiveis: ${city.stats.eligible}`,
        `- enfileirados: ${city.stats.enqueued}`,
        `- iniciados: ${city.stats.started}`,
        `- finalizados: ${city.stats.completed}`,
        `- requeue operacional: ${city.stats.requeued}`,
        `- pendentes de janela: ${city.stats.pendingWindow}`,
        `- window busy requeues: ${city.stats.windowBusyRequeues}`,
        `- nao terminais no fechamento: ${city.stats.nonTerminalAtClose}`,
        `- ignorados: ${city.stats.ignored}`,
        `- consultados: ${city.stats.consulted}`,
        `- sem debitos: ${city.stats.noDebts}`,
        `- com debitos: ${city.stats.withDebts}`,
        `- pdf valido: ${city.stats.pdfValid}`,
        `- envios simulados: ${city.stats.simulatedDispatches}`,
        `- dispatches reais: ${city.stats.dispatchesCreated}`,
        `- submissões ao provider: ${city.stats.providerSubmissions}`,
        `- enviados reais: ${city.stats.sent}`,
        `- bloqueados: ${city.stats.blocked}`,
        `- erros: ${city.stats.errors}`,
        `- falhas: ${city.stats.failed}`,
        `- stale: ${city.stats.stale}`,
        `- timeouts: ${city.stats.timedOut}`,
        `- total em taxas: ${city.stats.totalAmount.toFixed(2)}`,
        `- health provider: ${city.providerHealth.healthStatus}`,
        `- health criado/iniciado/finalizado: ${city.providerHealth.created}/${city.providerHealth.started}/${city.providerHealth.completed}`,
        `- health falhas/stale/timeouts: ${city.providerHealth.failed}/${city.providerHealth.stale}/${city.providerHealth.timedOut}`,
        `- health taxas sucesso/erro/stale: ${(city.providerHealth.successRate * 100).toFixed(1)}% / ${(city.providerHealth.errorRate * 100).toFixed(1)}% / ${(city.providerHealth.staleRate * 100).toFixed(1)}%`,
        `- providerMessageIds: ${city.providerMessageIds.join(", ") || "-"}`,
        `- bloqueios: ${this.renderReasonMap(city.blockedTypes)}`,
        `- ignorados por tipo: ${this.renderReasonMap(city.ignoredTypes)}`,
        `- falhas: ${this.renderReasonMap(city.failureTypes)}`
        ,
        `- cidade indisponivel: ${city.errors.some((item) => item.providerUnavailable === true) ? "sim" : "nao"}`
      ].join("\n");
    });

    return [
      `# Relatorio Diario de Taxas ${summary.date}`,
      "",
      `- dailyRunId: ${summary.dailyRunId}`,
      `- status geral: ${summary.status}`,
      `- trigger: ${summary.trigger}`,
      `- timezone: ${summary.timezone}`,
      `- cron: ${summary.cron}`,
      `- inicio: ${summary.startedAt}`,
      `- fim: ${summary.finishedAt}`,
      `- ordem: ${summary.cityOrder.join(" -> ")}`,
      `- fila: ${summary.queueName}`,
      `- redis: ${summary.redisVersion}`,
      "",
      "## Consolidado",
      "",
      `- clientes carregados: ${summary.totals.loaded}`,
      `- clientes elegiveis: ${summary.totals.eligible}`,
      `- clientes enfileirados: ${summary.totals.enqueued}`,
      `- clientes iniciados: ${summary.totals.started}`,
      `- clientes finalizados: ${summary.totals.completed}`,
      `- clientes com requeue operacional: ${summary.totals.requeued}`,
      `- pendentes de janela: ${summary.totals.pendingWindow}`,
      `- window busy requeues: ${summary.totals.windowBusyRequeues}`,
      `- nao terminais no fechamento: ${summary.totals.nonTerminalAtClose}`,
      `- clientes ignorados: ${summary.totals.ignored}`,
      `- clientes consultados: ${summary.totals.consulted}`,
      `- sem debitos: ${summary.totals.noDebts}`,
      `- com debitos: ${summary.totals.withDebts}`,
      `- com pdf valido: ${summary.totals.pdfValid}`,
      `- envios simulados: ${summary.totals.simulatedDispatches}`,
      `- dispatches reais: ${summary.totals.dispatchesCreated}`,
      `- submissoes ao provider: ${summary.totals.providerSubmissions}`,
      `- enviados reais: ${summary.totals.sent}`,
      `- bloqueados: ${summary.totals.blocked}`,
      `- erros: ${summary.totals.errors}`,
      `- falhas: ${summary.totals.failed}`,
      `- stale: ${summary.totals.stale}`,
      `- timeouts: ${summary.totals.timedOut}`,
      `- valores totais: ${summary.totals.totalAmount.toFixed(2)}`,
      `- providerMessageIds: ${summary.providerMessageIds.join(", ") || "-"}`,
      `- bloqueios por tipo: ${this.renderReasonMap(summary.blockedTypes)}`,
      `- ignorados por tipo: ${this.renderReasonMap(summary.ignoredTypes)}`,
      `- falhas por tipo: ${this.renderReasonMap(summary.failureTypes)}`,
      `- fechamento com nao terminais: ${summary.batchClosedWithNonTerminalConsultations ? "sim" : "nao"}`,
      `- nao terminais antes da normalizacao: ${summary.nonTerminalCount}`,
      `- nao terminais por status: ${this.renderReasonMap(summary.nonTerminalByStatus)}`,
      "",
      "## Provider Health",
      "",
      ...summary.cityOrder.map((cityCode) => {
        const health = summary.providerHealth[cityCode];
        if (!health) {
          return `- ${cityCode}: sem dados`;
        }
        return `- ${cityCode}: ${health.healthStatus} | criadas=${health.created} iniciadas=${health.started} finalizadas=${health.completed} falhas=${health.failed} stale=${health.stale} timeouts=${health.timedOut} sucesso=${(health.successRate * 100).toFixed(1)}% erro=${(health.errorRate * 100).toFixed(1)}% stale=${(health.staleRate * 100).toFixed(1)}%`;
      }),
      "",
      ...citySections,
      "",
      "## Logs e Seguranca",
      "",
      ...summary.logs.slice(-30).map((entry) => `- ${entry.at}: ${entry.event}`)
    ].join("\n");
  }

  private renderReasonMap(input: Record<string, number>) {
    const items = Object.entries(input);
    if (!items.length) {
      return "-";
    }
    return items.map(([key, value]) => `${key}=${value}`).join(", ");
  }

  private countsTowardProviderFailureStreak(reason: string) {
    const normalized = String(reason ?? "").toUpperCase();
    if (!normalized) {
      return false;
    }
    if (
      normalized.includes("STALE_NON_TERMINAL")
      || normalized.includes("TIMEOUT")
      || normalized.includes("CITY_RUN_TIMEOUT_WAITING_TERMINAL_STATUS")
      || normalized.includes("STOPPED_ERROR_RATE_THRESHOLD")
      || normalized.includes("CONSULTATION_ALREADY_RUNNING")
      || normalized.includes("GOIANIA_PROVIDER_WINDOW_BUSY")
      || normalized.includes("ALREADY_SENT_TODAY")
      || normalized.includes("BLOCKED_")
    ) {
      return false;
    }
    return true;
  }

  private assertOperationalThresholds(
    result: CityRunResult,
    stats: CityRuntimeStats,
    providerFailureStreak: number
  ) {
    const minProcessed = this.readNumber("DAILY_BATCH_ERROR_RATE_MIN_PROCESSED", 10);
    const maxErrorRate = this.readNumber("DAILY_BATCH_ERROR_RATE_THRESHOLD", 0.3);
    const maxProviderFailureStreak = this.readNumber("DAILY_BATCH_PROVIDER_FAILURE_STREAK_THRESHOLD", 3);
    const processed = stats.consulted;
    const errorRate = processed > 0 ? stats.errors / processed : 0;

    if (processed >= minProcessed && errorRate > maxErrorRate) {
      result.logs.push({
        event: "OPERATIONAL_ERROR_RATE_THRESHOLD_EXCEEDED",
        at: new Date().toISOString(),
        reason: "STOPPED_ERROR_RATE_THRESHOLD",
        processed,
        errors: stats.errors,
        errorRate
      });
    }

    if (providerFailureStreak >= maxProviderFailureStreak) {
      result.logs.push({
        event: "OPERATIONAL_PROVIDER_REJECTION_STREAK_EXCEEDED",
        at: new Date().toISOString(),
        reason: "STOPPED_PROVIDER_REJECTION_STREAK",
        providerFailureStreak
      });
    }
  }

  private async waitForTerminal(cityCode: CityCode, consultationIds: string[]) {
    const timeoutMs = this.readCityTimeoutMs(cityCode);
    const started = Date.now();
    while (consultationIds.length && Date.now() - started < timeoutMs) {
      const items = await this.prisma.consultation.findMany({
        where: { id: { in: consultationIds } },
        select: {
          id: true,
          status: true,
          startedAt: true,
          assignedWorkerId: true,
          lockExpiresAt: true,
          lastHeartbeatAt: true,
          timeoutAt: true,
          errorMessage: true,
          updatedAt: true
        }
      });

      const staleItems = items.filter((item) => !this.terminalStatuses.has(item.status) && this.isCityRunStale(item, cityCode));
      if (staleItems.length) {
        await this.markStaleConsultationsTerminal(staleItems, cityCode);
        continue;
      }

      if (items.every((item) => this.terminalStatuses.has(item.status))) {
        return {
          timedOut: false,
          normalizedCount: 0
        };
      }
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }

    const pendingItems = await this.prisma.consultation.findMany({
      where: { id: { in: consultationIds } },
      select: {
        id: true,
        status: true,
        startedAt: true,
        assignedWorkerId: true,
        lockExpiresAt: true,
        lastHeartbeatAt: true,
        timeoutAt: true,
        errorMessage: true,
        updatedAt: true
      }
    });
    const staleItems = pendingItems.filter((item) => !this.terminalStatuses.has(item.status) && this.isCityRunStale(item, cityCode));
    if (staleItems.length) {
      await this.markStaleConsultationsTerminal(staleItems, cityCode);
      const remaining = await this.prisma.consultation.findMany({
        where: { id: { in: consultationIds } },
        select: { status: true }
      });
      if (remaining.every((item) => this.terminalStatuses.has(item.status))) {
        return {
          timedOut: false,
          normalizedCount: 0
        };
      }
    }

    const normalizedCount = pendingItems.filter((item) => !this.terminalStatuses.has(item.status)).length;
    await this.markTimedOutConsultationsTerminal(pendingItems, cityCode, "TIMEOUT_OPERATIONAL_BATCH_CLOSED");
    return {
      timedOut: true,
      normalizedCount
    };
  }

  private normalizeMunicipalRegistration(value: string) {
    const digits = String(value ?? "").replace(/\D/g, "");
    return digits || String(value ?? "").trim().toLowerCase();
  }

  private isActiveConsultationFresh(
    input: {
      municipalRegistration: string;
      status: ConsultationStatus;
      assignedWorkerId: string | null;
      lockExpiresAt: Date | null;
      lastHeartbeatAt: Date | null;
      timeoutAt: Date | null;
      updatedAt: Date;
    },
    providerCode: string
  ) {
    const now = Date.now();
    const staleMs = this.readProviderStaleMs(providerCode);
    const hasLiveLock = Boolean(input.lockExpiresAt && input.lockExpiresAt.getTime() > now);
    const hasFreshHeartbeat = Boolean(input.lastHeartbeatAt && now - input.lastHeartbeatAt.getTime() <= staleMs);

    if (hasLiveLock || hasFreshHeartbeat) {
      return true;
    }
    if (input.timeoutAt && input.timeoutAt.getTime() <= now) {
      return false;
    }
    if (input.status === ConsultationStatus.QUEUED || input.status === ConsultationStatus.RETRYING) {
      return now - input.updatedAt.getTime() <= staleMs;
    }
    return false;
  }

  private isCityRunStale(
    input: {
      status: ConsultationStatus;
      startedAt: Date | null;
      assignedWorkerId: string | null;
      lockExpiresAt: Date | null;
      lastHeartbeatAt: Date | null;
      timeoutAt: Date | null;
      updatedAt: Date;
    },
    cityCode: CityCode
  ) {
    const now = Date.now();
    const staleMs = this.readProviderStaleMs(CITY_PROVIDER_MAP[cityCode].providerCode);
    const hasLiveLock = Boolean(input.lockExpiresAt && input.lockExpiresAt.getTime() > now);
    const hasFreshHeartbeat = Boolean(input.lastHeartbeatAt && now - input.lastHeartbeatAt.getTime() <= staleMs);

    if (hasLiveLock || hasFreshHeartbeat) {
      return false;
    }
    if (!input.startedAt && (input.status === ConsultationStatus.QUEUED || input.status === ConsultationStatus.RETRYING)) {
      return false;
    }
    if (input.timeoutAt && input.timeoutAt.getTime() <= now) {
      return true;
    }
    if (input.lockExpiresAt && input.lockExpiresAt.getTime() <= now) {
      return true;
    }
    if (input.lastHeartbeatAt && now - input.lastHeartbeatAt.getTime() > staleMs) {
      return true;
    }
    if (!input.assignedWorkerId && !input.lockExpiresAt && !input.lastHeartbeatAt) {
      return now - input.updatedAt.getTime() > staleMs;
    }
    return false;
  }

  private async markStaleConsultationsTerminal(
    items: Array<{
      id: string;
      status: ConsultationStatus;
      errorMessage: string | null;
    }>,
    cityCode: CityCode
  ) {
    const failedAt = new Date();
    await Promise.all(items.map((item) =>
      this.prisma.consultation.update({
        where: { id: item.id },
        data: {
          status: ConsultationStatus.TIMEOUT,
          failedAt,
          errorMessage: item.errorMessage ?? `${cityCode}_STALE_NON_TERMINAL`,
          lockedAt: null,
          lockToken: null,
          lockExpiresAt: null,
          assignedWorkerId: null,
          lastHeartbeatAt: null,
          timeoutAt: null
        }
      })
    ));
  }

  private async markTimedOutConsultationsTerminal(
    items: Array<{
      id: string;
      status: ConsultationStatus;
      errorMessage: string | null;
    }>,
    cityCode: CityCode,
    reason: string
  ) {
    const pending = items.filter((item) => !this.terminalStatuses.has(item.status));
    if (!pending.length) {
      return;
    }

    const failedAt = new Date();
    await Promise.all(pending.map((item) =>
      this.prisma.consultation.update({
        where: { id: item.id },
        data: {
          status: ConsultationStatus.TIMEOUT,
          failedAt,
          errorMessage: item.errorMessage ?? (
            reason === "TIMEOUT_OPERATIONAL_BATCH_CLOSED" || reason.startsWith("DAILY_BATCH_")
              ? reason
              : `${cityCode}_${reason}`
          ),
          lockedAt: null,
          lockToken: null,
          lockExpiresAt: null,
          assignedWorkerId: null,
          lastHeartbeatAt: null,
          timeoutAt: null
        }
      })
    ));
  }

  private readProviderStaleMs(providerCode: string) {
    if (providerCode === "goiania") {
      return this.readNumber("GOIANIA_STALE_AFTER_MS", 60000);
    }
    if (providerCode === "aparecida") {
      return this.readNumber("APARECIDA_STALE_AFTER_MS", 120000);
    }
    return this.readNumber("DAILY_BATCH_STALE_AFTER_MS", 60000);
  }

  private readCityTimeoutMs(cityCode: CityCode) {
    if (cityCode === "GOIANIA") {
      return this.readNumber("DAILY_BATCH_CITY_TIMEOUT_MS_GOIANIA", 1000 * 60 * 90);
    }
    if (cityCode === "APARECIDA_DE_GOIANIA") {
      return this.readNumber("DAILY_BATCH_CITY_TIMEOUT_MS_APARECIDA", 1000 * 60 * 30);
    }
    return this.readNumber("DAILY_BATCH_CITY_TIMEOUT_MS", 1000 * 60 * 20);
  }

  private reconcileConsultationStats(
    stats: CityRuntimeStats,
    consultations: Array<{
      status: ConsultationStatus;
      startedAt: Date | null;
      errorMessage: string | null;
      metadata?: Prisma.JsonValue | null;
      normalizedDebts: Array<{ totalAmount: Prisma.Decimal }>;
    }>
  ) {
    const started = consultations.filter((item) => item.startedAt).length;
    const completed = consultations.filter((item) => this.terminalStatuses.has(item.status)).length;
    const failed = consultations.filter((item) => this.failedStatuses.has(item.status)).length;
    const stale = consultations.filter((item) => String(item.errorMessage ?? "").includes("STALE_NON_TERMINAL")).length;
    const timedOut = consultations.filter((item) =>
      item.status === ConsultationStatus.TIMEOUT
      || String(item.errorMessage ?? "").includes("Execution timed out after")
    ).length;
    const requeued = consultations.filter((item) => this.readMetadataCount(item.metadata, "windowBusyRequeues") > 0).length;
    const pendingWindow = consultations.filter((item) =>
      this.activeConsultationStatuses.has(item.status)
      && this.readMetadataFlag(item.metadata, "providerWindowPending")
    ).length;
    const nonTerminalAtClose = consultations.filter((item) => this.activeConsultationStatuses.has(item.status)).length;
    const windowBusyRequeues = consultations.reduce(
      (sum, item) => sum + this.readMetadataCount(item.metadata, "windowBusyRequeues"),
      0
    );
    const successful = consultations.filter((item) =>
      item.status === ConsultationStatus.SUCCESS || item.status === ConsultationStatus.PARTIAL_SUCCESS
    );

    stats.enqueued = consultations.length;
    stats.started = started;
    stats.completed = completed;
    stats.requeued = requeued;
    stats.pendingWindow = pendingWindow;
    stats.windowBusyRequeues = windowBusyRequeues;
    stats.nonTerminalAtClose = nonTerminalAtClose;
    stats.consulted = started;
    stats.failed = failed;
    stats.stale = stale;
    stats.timedOut = timedOut;
    stats.noDebts = successful.filter((item) => item.normalizedDebts.length === 0).length;
    stats.withDebts = successful.filter((item) => item.normalizedDebts.length > 0).length;
    stats.totalAmount = successful.reduce(
      (sum, item) => sum + item.normalizedDebts.reduce((debtSum, debt) => debtSum + Number(debt.totalAmount), 0),
      0
    );
    stats.errors = Math.max(stats.errors, failed);
  }

  private createProviderHealthSummary(stats: CityRuntimeStats): ProviderHealthSummary {
    const created = stats.enqueued;
    const denominator = created > 0 ? created : 1;
    const successRate = stats.completed > 0 ? (stats.completed - stats.failed) / denominator : 0;
    const errorRate = stats.failed / denominator;
    const staleRate = stats.stale / denominator;
    const healthStatus: ProviderHealthSummary["healthStatus"] =
      staleRate > 0.01 || errorRate > 0.1
        ? errorRate > 0.3 || staleRate > 0.1
          ? "UNAVAILABLE"
          : "DEGRADED"
        : "HEALTHY";

    return {
      created,
      started: stats.started,
      completed: stats.completed,
      consulted: stats.consulted,
      failed: stats.failed,
      stale: stats.stale,
      timedOut: stats.timedOut,
      successRate,
      errorRate,
      staleRate,
      healthStatus
    };
  }

  private aggregateCityStats(cities: Record<CityCode, CityRunResult | null>): CityRuntimeStats {
    return Object.values(cities).reduce<CityRuntimeStats>((acc, city) => {
      if (!city) {
        return acc;
      }
      acc.loaded += city.stats.loaded ?? 0;
      acc.eligible += city.stats.eligible ?? 0;
      acc.enqueued += city.stats.enqueued ?? 0;
      acc.started += city.stats.started ?? 0;
      acc.completed += city.stats.completed ?? 0;
      acc.requeued += city.stats.requeued ?? 0;
      acc.pendingWindow += city.stats.pendingWindow ?? 0;
      acc.windowBusyRequeues += city.stats.windowBusyRequeues ?? 0;
      acc.nonTerminalAtClose += city.stats.nonTerminalAtClose ?? 0;
      acc.consulted += city.stats.consulted ?? 0;
      acc.noDebts += city.stats.noDebts ?? 0;
      acc.withDebts += city.stats.withDebts ?? 0;
      acc.pdfValid += city.stats.pdfValid ?? 0;
      acc.sent += city.stats.sent ?? 0;
      acc.simulatedDispatches += city.stats.simulatedDispatches ?? 0;
      acc.blocked += city.stats.blocked ?? 0;
      acc.ignored += city.stats.ignored ?? 0;
      acc.errors += city.stats.errors ?? 0;
      acc.failed += city.stats.failed ?? 0;
      acc.stale += city.stats.stale ?? 0;
      acc.timedOut += city.stats.timedOut ?? 0;
      acc.dispatchesCreated += city.stats.dispatchesCreated ?? 0;
      acc.providerSubmissions += city.stats.providerSubmissions ?? 0;
      acc.totalAmount += city.stats.totalAmount ?? 0;
      return acc;
    }, this.createEmptyStats());
  }

  private async closeResidualBatchConsultations(batchId: string): Promise<BatchNonTerminalClosureAudit> {
    const pending = await this.prisma.consultation.findMany({
      where: {
        OR: [
          { metadata: { path: ["batchId"], equals: batchId } },
          { metadata: { path: ["dailyBatch", "batchId"], equals: batchId } }
        ],
        status: {
          in: [
            ConsultationStatus.QUEUED,
            ConsultationStatus.PROCESSING,
            ConsultationStatus.RETRYING,
            ConsultationStatus.WAITING_FOR_MANUAL_CAPTCHA
          ]
        }
      },
      select: {
        id: true,
        status: true,
        errorMessage: true,
        metadata: true
      }
    });

    if (!pending.length) {
      return {
        batchClosedWithNonTerminalConsultations: false,
        nonTerminalCount: 0,
        nonTerminalByStatus: {},
        nonTerminalByCity: {
          APARECIDA_DE_GOIANIA: 0,
          GOIANIA: 0
        }
      };
    }

    const nonTerminalByStatus = pending.reduce<Record<string, number>>((acc, item) => {
      acc[item.status] = (acc[item.status] ?? 0) + 1;
      return acc;
    }, {});
    const nonTerminalByCity = pending.reduce<Record<CityCode, number>>((acc, item) => {
      const metadata = (item.metadata as Record<string, unknown> | null) ?? {};
      const dailyBatch = (metadata.dailyBatch as Record<string, unknown> | undefined) ?? {};
      const cityCode = String(dailyBatch.cityCode ?? metadata.cityCode ?? "");
      if (cityCode === "APARECIDA_DE_GOIANIA" || cityCode === "GOIANIA") {
        acc[cityCode] = (acc[cityCode] ?? 0) + 1;
      }
      return acc;
    }, {
      APARECIDA_DE_GOIANIA: 0,
      GOIANIA: 0
    });

    await this.markTimedOutConsultationsTerminal(
      pending.map((item) => ({
        id: item.id,
        status: item.status,
        errorMessage: item.errorMessage
      })),
      "GOIANIA",
      "TIMEOUT_OPERATIONAL_BATCH_CLOSED"
    );
    await this.consultationQueue.removeJobsForConsultationIds(pending.map((item) => item.id));

    return {
      batchClosedWithNonTerminalConsultations: true,
      nonTerminalCount: pending.length,
      nonTerminalByStatus,
      nonTerminalByCity
    };
  }

  private async refreshCityResultsFromDatabase(
    cities: Record<CityCode, CityRunResult | null>,
    nonTerminalByCity: Record<CityCode, number>
  ) {
    for (const cityCode of Object.keys(cities) as CityCode[]) {
      const city = cities[cityCode];
      if (!city || !city.consultationIds.length) {
        continue;
      }

      const consultations = await this.prisma.consultation.findMany({
        where: {
          id: {
            in: city.consultationIds
          }
        },
        include: {
          normalizedDebts: true,
          emailDispatches: {
            select: {
              id: true,
              providerMessageId: true,
              metadata: true,
              attachments: true
            }
          }
        }
      });
      if (!consultations.length) {
        continue;
      }

      const nextStats: CityRuntimeStats = {
        ...this.createEmptyStats(),
        loaded: city.stats.loaded,
        eligible: city.stats.eligible,
        blocked: city.stats.blocked,
        ignored: city.stats.ignored,
        simulatedDispatches: city.stats.simulatedDispatches
      };
      this.reconcileConsultationStats(nextStats, consultations);
      nextStats.nonTerminalAtClose = nonTerminalByCity[cityCode] ?? 0;

      const emailDispatchIds = new Set<string>();
      const providerMessageIds = new Set<string>();
      let pdfValid = 0;
      let dispatchesCreated = 0;
      let providerSubmissions = 0;
      let sent = 0;

      for (const consultation of consultations) {
        for (const dispatch of consultation.emailDispatches) {
          if (!emailDispatchIds.has(dispatch.id)) {
            emailDispatchIds.add(dispatch.id);
            dispatchesCreated += 1;
          }
          const dispatchMetadata = (dispatch.metadata as Record<string, unknown> | null) ?? {};
          const hasPdf = dispatch.attachments.some((item) => item.mimeType === "application/pdf");
          const attachmentValidated =
            dispatchMetadata.attachmentPayloadValidated === true
            || dispatchMetadata.attachmentDeliveryValidated === true;
          if (hasPdf && attachmentValidated) {
            pdfValid += 1;
          }
          if (dispatch.providerMessageId) {
            providerMessageIds.add(dispatch.providerMessageId);
            providerSubmissions += 1;
            sent += 1;
          }
        }
      }

      nextStats.pdfValid = Math.max(nextStats.pdfValid, pdfValid);
      nextStats.dispatchesCreated = dispatchesCreated;
      nextStats.providerSubmissions = providerSubmissions;
      nextStats.sent = sent;

      city.stats = nextStats;
      city.executionIds = consultations.map((item) => item.id);
      city.emailDispatchIds = [...emailDispatchIds];
      city.providerMessageIds = [...providerMessageIds];
      city.providerHealth = this.createProviderHealthSummary(nextStats);
    }
  }

  private collectArray(cities: Record<CityCode, CityRunResult | null>, key: keyof Pick<CityRunResult, "consultationIds" | "executionIds" | "emailDispatchIds" | "providerMessageIds">) {
    return Object.values(cities).flatMap((city) => city?.[key] ?? []);
  }

  private collectLogs(cities: Record<CityCode, CityRunResult | null>) {
    return Object.values(cities).flatMap((city) => city?.logs ?? []);
  }

  private mergeReasonCounters(cities: Record<CityCode, CityRunResult | null>, key: "blockedTypes" | "ignoredTypes" | "failureTypes") {
    const counters: Record<string, number> = {};
    for (const city of Object.values(cities)) {
      if (!city) {
        continue;
      }
      for (const [reason, count] of Object.entries(city[key])) {
        counters[reason] = (counters[reason] ?? 0) + count;
      }
    }
    return counters;
  }

  private collectProviderHealth(cities: Record<CityCode, CityRunResult | null>) {
    return {
      APARECIDA_DE_GOIANIA: cities.APARECIDA_DE_GOIANIA?.providerHealth ?? null,
      GOIANIA: cities.GOIANIA?.providerHealth ?? null
    };
  }

  private createEmptyStats(): CityRuntimeStats {
    return {
      loaded: 0,
      eligible: 0,
      enqueued: 0,
      started: 0,
      completed: 0,
      requeued: 0,
      pendingWindow: 0,
      windowBusyRequeues: 0,
      nonTerminalAtClose: 0,
      consulted: 0,
      noDebts: 0,
      withDebts: 0,
      pdfValid: 0,
      sent: 0,
      simulatedDispatches: 0,
      blocked: 0,
      ignored: 0,
      errors: 0,
      failed: 0,
      stale: 0,
      timedOut: 0,
      dispatchesCreated: 0,
      providerSubmissions: 0,
      totalAmount: 0
    };
  }

  private evaluateScheduledTiming(input: {
    startedAt: Date;
    dateKey: string;
    timezone: string;
    cron: string;
  }) {
    const toleranceMinutes = this.readNumber("DAILY_BATCH_SCHEDULE_START_TOLERANCE_MINUTES", 2);
    const skipLateRun = this.readBoolean("DAILY_BATCH_SKIP_LATE_SCHEDULED_RUN", true);
    const [minuteRaw = "0", hourRaw = "10"] = input.cron.split(/\s+/);
    const expectedMinute = Number(minuteRaw);
    const expectedHour = Number(hourRaw);

    if (!Number.isFinite(expectedMinute) || !Number.isFinite(expectedHour)) {
      return null;
    }

    const [year, month, day] = input.dateKey.split("-").map((value) => Number(value));
    const base = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
    const expectedUtc = this.zonedDateTimeToUtc(base, input.timezone, expectedHour, expectedMinute, 0, 0);
    const startedAtLocal = this.formatLocalDateTime(input.startedAt, input.timezone);
    const expectedLocalTime = `${input.dateKey} ${String(expectedHour).padStart(2, "0")}:${String(expectedMinute).padStart(2, "0")}:00 ${input.timezone}`;
    const lateByMinutes = Math.max(0, Math.floor((input.startedAt.getTime() - expectedUtc.getTime()) / 60000));
    const outsideWindow = input.startedAt.getTime() > expectedUtc.getTime() + (toleranceMinutes * 60_000);

    return {
      expectedLocalTime,
      startedAtLocal,
      acceptedWindow: `${input.dateKey} ${String(expectedHour).padStart(2, "0")}:${String(expectedMinute).padStart(2, "0")}:00 até ${input.dateKey} ${String(expectedHour).padStart(2, "0")}:${String(expectedMinute + toleranceMinutes).padStart(2, "0")}:00 ${input.timezone}`,
      lateByMinutes,
      outsideWindow,
      skipLateRun: outsideWindow && skipLateRun
    };
  }

  private formatLocalDateTime(value: Date, timeZone: string) {
    const parts = new Intl.DateTimeFormat("sv-SE", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23"
    }).formatToParts(value).reduce<Record<string, string>>((acc, part) => {
      if (part.type !== "literal") {
        acc[part.type] = part.value;
      }
      return acc;
    }, {});

    return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second} ${timeZone}`;
  }

  private resolveCityOrder(input?: string[]) {
    const raw = input?.length
      ? input
      : (process.env.DAILY_BATCH_CITY_ORDER ?? "APARECIDA_DE_GOIANIA,GOIANIA")
          .split(",")
          .map((value) => value.trim())
          .filter(Boolean);

    const normalized = raw
      .map((value) => value.toUpperCase())
      .map((value) => {
        if (value === "APARECIDA" || value === "APARECIDA_DE_GOIANIA") {
          return "APARECIDA_DE_GOIANIA";
        }
        if (value === "GOIANIA") {
          return "GOIANIA";
        }
        return null;
      })
      .filter((value): value is CityCode => value === "APARECIDA_DE_GOIANIA" || value === "GOIANIA");

    return normalized.length ? normalized : (["APARECIDA_DE_GOIANIA", "GOIANIA"] as CityCode[]);
  }

  private reduceReasons(reasons: string[]) {
    return reasons.reduce<Record<string, number>>((acc, reason) => {
      acc[reason] = (acc[reason] ?? 0) + 1;
      return acc;
    }, {});
  }

  private bumpCounter(input: Record<string, number>, key: string) {
    input[key] = (input[key] ?? 0) + 1;
  }

  private readNumber(key: string, fallback: number) {
    const raw = process.env[key]?.trim();
    if (!raw) {
      return fallback;
    }
    const value = Number(raw);
    return Number.isFinite(value) ? value : fallback;
  }

  private readClientLimit(...keys: string[]) {
    for (const key of keys) {
      const raw = process.env[key]?.trim();
      if (!raw) {
        continue;
      }
      const value = Number(raw);
      if (!Number.isFinite(value) || value <= 0) {
        return undefined;
      }
      return Math.trunc(value);
    }
    return undefined;
  }

  private readBoolean(key: string, fallback: boolean) {
    const value = process.env[key]?.trim().toLowerCase();
    return value ? value === "true" : fallback;
  }

  private resolveBatchEmailDryRun(payload: DailyBatchJobPayload) {
    const configuredDryRun = this.readBoolean("DAILY_BATCH_DRY_RUN", true);
    const requestedDryRun = payload.dryRun ?? configuredDryRun;
    if (requestedDryRun) {
      return true;
    }

    if (!this.readBoolean("EMAIL_ALLOW_REAL_RECIPIENTS", false)) {
      return true;
    }

    return false;
  }

  private resolveBatchSecurity(payload: DailyBatchJobPayload): BatchSecurityResolution {
    const reasons: string[] = [];
    const configuredDryRun = this.readBoolean("DAILY_BATCH_DRY_RUN", true);
    const emailTestMode = this.readBoolean("EMAIL_TEST_MODE", true);
    const allowRealRecipients = this.readBoolean("EMAIL_ALLOW_REAL_RECIPIENTS", false);
    const payloadRequestedReal = payload.dryRun === false;
    let effectiveDryRun = this.resolveBatchEmailDryRun(payload);

    if (configuredDryRun && payloadRequestedReal) {
      reasons.push("DAILY_BATCH_DRY_RUN=true and payload.dryRun=false");
      effectiveDryRun = true;
    }

    if (emailTestMode && payloadRequestedReal) {
      reasons.push("EMAIL_TEST_MODE=true and payload requested real send");
      effectiveDryRun = true;
    }

    if (!allowRealRecipients && payloadRequestedReal) {
      reasons.push("EMAIL_ALLOW_REAL_RECIPIENTS=false and payload requested real send");
      effectiveDryRun = true;
    }

    if (!effectiveDryRun && (configuredDryRun || emailTestMode || !allowRealRecipients)) {
      throw new Error("SECURITY_PRECHECK_FAILED");
    }

    return {
      effectiveDryRun,
      overridden: reasons.length > 0,
      reasons
    };
  }

  private async assertCityPreflight(cityCode: CityCode) {
    if (cityCode === "APARECIDA_DE_GOIANIA") {
      await this.assertAparecidaPreflight();
      return;
    }

    if (cityCode !== "GOIANIA") {
      return;
    }

    const host = "tributos.goiania.go.gov.br";
    const url = "https://tributos.goiania.go.gov.br/PortalTributos/";

    try {
      const addresses = await dns.lookup(host, { all: true });
      if (!addresses.length) {
        throw new Error("GOIANIA_PROVIDER_DNS_FAILURE");
      }
    } catch {
      throw new Error("GOIANIA_PROVIDER_DNS_FAILURE");
    }

    try {
      const response = await fetch(url, {
        method: "HEAD",
        redirect: "follow",
        signal: AbortSignal.timeout(30_000)
      });

      if (response.status >= 500) {
        throw new Error("GOIANIA_PROVIDER_NETWORK_UNAVAILABLE");
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes("ENOTFOUND") || message.includes("ERR_NAME_NOT_RESOLVED")) {
        throw new Error("GOIANIA_PROVIDER_DNS_FAILURE");
      }
      throw new Error("GOIANIA_PROVIDER_NETWORK_UNAVAILABLE");
    }
  }

  private async assertAparecidaPreflight() {
    const delaysMs = [
      this.readNumber("APARECIDA_PREFLIGHT_RETRY_DELAY_MS_1", 10_000),
      this.readNumber("APARECIDA_PREFLIGHT_RETRY_DELAY_MS_2", 30_000),
      this.readNumber("APARECIDA_PREFLIGHT_RETRY_DELAY_MS_3", 60_000)
    ];
    const attempts = delaysMs.length + 1;
    let consecutive503 = 0;
    let lastError: unknown = null;

    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        const response = await fetch(process.env.APARECIDA_BASE_URL ?? "https://sigp.aparecida.go.gov.br/sig", {
          method: "GET",
          redirect: "follow",
          signal: AbortSignal.timeout(30_000)
        });
        if (response.status >= 500) {
          throw new Error(`HTTP ${response.status}`);
        }
        return;
      } catch (error) {
        lastError = error;
        const message = error instanceof Error ? error.message : String(error);
        const is503 = message.includes("HTTP 503");
        consecutive503 = is503 ? consecutive503 + 1 : 0;

        if (consecutive503 >= attempts) {
          throw new Error("APARECIDA_BOOTSTRAP_HTTP_503");
        }

        if (!is503) {
          throw error;
        }

        const delayMs = delaysMs[attempt - 1] ?? 0;
        if (delayMs > 0) {
          await this.sleep(delayMs);
        }
      }
    }

    throw lastError instanceof Error ? lastError : new Error("APARECIDA_PROVIDER_UNAVAILABLE");
  }

  private async sleep(delayMs: number) {
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }

  private readMetadataCount(metadata: Prisma.JsonValue | null | undefined, key: string) {
    const value = (metadata && typeof metadata === "object" && !Array.isArray(metadata))
      ? (metadata as Record<string, unknown>)[key]
      : null;
    return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.trunc(value) : 0;
  }

  private readMetadataFlag(metadata: Prisma.JsonValue | null | undefined, key: string) {
    const value = (metadata && typeof metadata === "object" && !Array.isArray(metadata))
      ? (metadata as Record<string, unknown>)[key]
      : null;
    return value === true;
  }

  private classifyCityRunFatalStatus(cityCode: CityCode, error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    if (cityCode === "APARECIDA_DE_GOIANIA" && message === "APARECIDA_BOOTSTRAP_HTTP_503") {
      return "APARECIDA_BOOTSTRAP_HTTP_503";
    }
    if (cityCode === "GOIANIA" && message === "GOIANIA_PROVIDER_DNS_FAILURE") {
      return "GOIANIA_PROVIDER_DNS_FAILURE";
    }
    if (cityCode === "GOIANIA" && message === "GOIANIA_PROVIDER_NETWORK_UNAVAILABLE") {
      return "GOIANIA_PROVIDER_NETWORK_UNAVAILABLE";
    }
    return `${cityCode}_FATAL_PROVIDER_ERROR`;
  }

  private isProviderUnavailableStatus(status: string) {
    return [
      "APARECIDA_BOOTSTRAP_HTTP_503",
      "GOIANIA_PROVIDER_DNS_FAILURE",
      "GOIANIA_PROVIDER_NETWORK_UNAVAILABLE"
    ].includes(status);
  }

  private describeCityFailure(error: unknown, fallback: string) {
    if (error instanceof Error && error.message) {
      return error.message;
    }
    return fallback;
  }

  private dateKey(timeZone: string) {
    const formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    });
    return formatter.format(new Date());
  }

  private dayRange(dateKey: string, timeZone: string) {
    const [year, month, day] = dateKey.split("-").map((value) => Number(value));
    const utcGuess = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
    const start = this.zonedDateTimeToUtc(utcGuess, timeZone, 0, 0, 0, 0);
    const end = this.zonedDateTimeToUtc(utcGuess, timeZone, 24, 0, 0, 0);
    return { start, end };
  }

  private zonedDateTimeToUtc(base: Date, timeZone: string, hour: number, minute: number, second: number, millisecond: number) {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).formatToParts(base).reduce<Record<string, string>>((acc, part) => {
      if (part.type !== "literal") {
        acc[part.type] = part.value;
      }
      return acc;
    }, {});

    const utc = new Date(Date.UTC(
      Number(parts.year),
      Number(parts.month) - 1,
      Number(parts.day),
      hour,
      minute,
      second,
      millisecond
    ));
    const local = new Date(utc.toLocaleString("en-US", { timeZone }));
    return new Date(utc.getTime() - (local.getTime() - utc.getTime()));
  }

  private async nextExecutionAt(cron: string, timeZone: string) {
    const [minuteRaw, hourRaw] = cron.split(/\s+/);
    const minute = Number(minuteRaw);
    const hour = Number(hourRaw);
    if (!Number.isFinite(minute) || !Number.isFinite(hour)) {
      return null;
    }

    const now = new Date();
    const todayDateKey = this.dateKey(timeZone);
    let next = this.zonedDateTimeToUtc(now, timeZone, hour, minute, 0, 0);
    if (next.getTime() <= now.getTime()) {
      const nextBase = new Date(this.dayRange(todayDateKey, timeZone).end.getTime() + 1000);
      next = this.zonedDateTimeToUtc(nextBase, timeZone, hour, minute, 0, 0);
    }
    return next.toISOString();
  }

  private isValidEmail(value: string | null | undefined) {
    if (!value) {
      return false;
    }
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(value.trim());
  }

  private classifyInfraAlertCode(message: string) {
    const normalized = message.toUpperCase();
    if (normalized.includes("REDIS")) return "REDIS_ERROR";
    if (normalized.includes("PRISMA") || normalized.includes("DATABASE")) return "DATABASE_ERROR";
    return "DAILY_BATCH_FAILED";
  }
}
