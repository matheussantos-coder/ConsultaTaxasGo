import { Injectable } from "@nestjs/common";
import { ConsultationStatus } from "@prisma/client";
import { WORKER_HEARTBEAT_STALE_MS } from "@fiscal/shared";
import { PrismaService } from "../../modules/prisma/prisma.service";
import { QueueService } from "../../modules/queue/queue.service";

@Injectable()
export class MetricsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queueService: QueueService
  ) {}

  async renderPrometheus() {
    const [
      total,
      success,
      failed,
      retries,
      averageDuration,
      activeWorkers,
      dlqCount,
      goianiaSuccess,
      goianiaFailure,
      captchaDetected,
      browserLaunchTotal,
      screenshotCaptureTotal,
      sessionReuseTotal,
      dueDateSelectedTotal,
      dueDateFallbackTotal,
      captchaSolverTotal,
      captchaSolverSuccessTotal,
      captchaSolverFailureTotal,
      captchaSolverTimeoutTotal,
      captchaTokenInjectionTotal,
      captchaValidationSuccessTotal,
      captchaValidationFailureTotal,
      captchaSolverLatency,
      captchaResolutionTotal,
      captchaResolutionSuccessTotal,
      captchaResolutionFailureTotal,
      manualCaptchaTotal,
      manualCaptchaSuccessTotal,
      manualCaptchaTimeoutTotal,
      manualCaptchaWaitMs,
      manualBrowserSessionsTotal,
      captchaProviderAttempts,
      captchaProviderFallbacks,
      realPdfCaptureTotal,
      realEmissionTotal,
      goianiaDebtsPageTotal,
      nopechaExtensionMetrics,
      duamHtmlCaptureTotal,
      duamPdfCaptureTotal
    ] = await Promise.all([
      this.prisma.consultation.count(),
      this.prisma.consultation.count({
        where: {
          status: {
            in: [ConsultationStatus.SUCCESS, ConsultationStatus.PARTIAL_SUCCESS]
          }
        }
      }),
      this.prisma.consultation.count({
        where: {
          status: {
            in: [ConsultationStatus.FAILED, ConsultationStatus.BLOCKED, ConsultationStatus.TIMEOUT]
          }
        }
      }),
      this.prisma.consultation.count({
        where: {
          retryCount: {
            gt: 0
          }
        }
      }),
      this.prisma.$queryRaw<Array<{ avg: number | null }>>`
        SELECT AVG(EXTRACT(EPOCH FROM ("completedAt" - "startedAt")) * 1000) AS avg
        FROM "Consultation"
        WHERE "startedAt" IS NOT NULL AND "completedAt" IS NOT NULL
      `,
      this.prisma.workerHeartbeat.count({
        where: {
          lastSeenAt: {
            gte: new Date(Date.now() - WORKER_HEARTBEAT_STALE_MS)
          }
        }
      }),
      this.queueService.getDlq().count(),
      this.prisma.consultation.count({
        where: {
          provider: {
            code: "goiania"
          },
          status: {
            in: [ConsultationStatus.SUCCESS, ConsultationStatus.PARTIAL_SUCCESS]
          }
        }
      }),
      this.prisma.consultation.count({
        where: {
          provider: {
            code: "goiania"
          },
          status: {
            in: [ConsultationStatus.FAILED, ConsultationStatus.BLOCKED, ConsultationStatus.TIMEOUT]
          }
        }
      }),
      this.prisma.executionEvent.count({
        where: {
          type: "CAPTCHA_DETECTED"
        }
      }),
      this.prisma.executionEvent.count({
        where: {
          type: "BROWSER_STARTED"
        }
      }),
      this.prisma.executionEvent.count({
        where: {
          type: "SCREENSHOT_CAPTURED"
        }
      }),
      this.prisma.executionEvent.count({
        where: {
          type: "SESSION_REUSED"
        }
      }),
      this.prisma.executionEvent.count({
        where: {
          type: "DUE_DATE_SELECTED"
        }
      }),
      this.prisma.executionEvent.count({
        where: {
          type: "DUE_DATE_FALLBACK_ACTIVATED"
        }
      }),
      this.prisma.executionEvent.count({
        where: {
          type: "CAPTCHA_SOLVER_STARTED"
        }
      }),
      this.prisma.executionEvent.count({
        where: {
          type: "CAPTCHA_TOKEN_RECEIVED"
        }
      }),
      this.prisma.executionEvent.count({
        where: {
          type: "CAPTCHA_SOLVER_FAILED"
        }
      }),
      this.prisma.executionEvent.count({
        where: {
          type: "CAPTCHA_SOLVER_TIMEOUT"
        }
      }),
      this.prisma.executionEvent.count({
        where: {
          type: "CAPTCHA_TOKEN_INJECTED"
        }
      }),
      this.prisma.executionEvent.count({
        where: {
          type: "CAPTCHA_VALIDATION_SUCCEEDED"
        }
      }),
      this.prisma.executionEvent.count({
        where: {
          type: "CAPTCHA_VALIDATION_FAILED"
        }
      }),
      this.prisma.$queryRaw<Array<{ avg: number | null }>>`
        SELECT AVG("latencyMs") AS avg
        FROM "CaptchaSolverAttempt"
        WHERE "latencyMs" IS NOT NULL
      `,
      this.prisma.captchaSolverAttempt.count(),
      this.prisma.captchaSolverAttempt.count({
        where: {
          success: true
        }
      }),
      this.prisma.captchaSolverAttempt.count({
        where: {
          success: false
        }
      }),
      this.prisma.executionEvent.count({
        where: {
          type: "MANUAL_CAPTCHA_REQUIRED"
        }
      }),
      this.prisma.executionEvent.count({
        where: {
          type: "MANUAL_CAPTCHA_COMPLETED"
        }
      }),
      this.prisma.executionEvent.count({
        where: {
          type: "MANUAL_CAPTCHA_TIMEOUT"
        }
      }),
      this.prisma.$queryRaw<Array<{ avg: number | null }>>`
        SELECT AVG(CAST(metadata->>'waitMs' AS DOUBLE PRECISION)) AS avg
        FROM "ExecutionEvent"
        WHERE type = 'MANUAL_CAPTCHA_COMPLETED'
          AND metadata ? 'waitMs'
      `,
      this.prisma.executionEvent.count({
        where: {
          type: "MANUAL_CAPTCHA_WAIT_STARTED"
        }
      }),
      this.prisma.$queryRaw<Array<{
        provider: string;
        municipality: string;
        latencyMs: number | null;
        status: string;
      }>>`
        SELECT
          csa."solverProvider" AS provider,
          p."code" AS municipality,
          csa."latencyMs" AS "latencyMs",
          CASE
            WHEN csa."success" = TRUE THEN 'success'
            WHEN csa."failureReason" = 'TIMEOUT' THEN 'timeout'
            ELSE 'failure'
          END AS status
        FROM "CaptchaSolverAttempt" csa
        INNER JOIN "Consultation" c ON c."id" = csa."consultationId"
        INNER JOIN "Provider" p ON p."id" = c."providerId"
      `,
      this.prisma.$queryRaw<Array<{
        provider: string;
        municipality: string;
        total: bigint;
      }>>`
        SELECT
          COALESCE(metadata->>'provider', 'unknown') AS provider,
          COALESCE(metadata->>'providerCode', 'unknown') AS municipality,
          COUNT(*)::bigint AS total
        FROM "ExecutionEvent"
        WHERE type = 'CAPTCHA_PROVIDER_FALLBACK'
        GROUP BY 1, 2
      `,
      this.prisma.consultationEvidence.count({
        where: {
          evidenceType: "PDF_CAPTURED"
        }
      }),
      this.prisma.executionEvent.count({
        where: {
          type: "EMISSION_REQUEST_CAPTURED"
        }
      }),
      this.prisma.protocolStep.count({
        where: {
          stepKind: "DEBTS_SCREEN",
          providerCode: "goiania"
        }
      }),
      this.prisma.$queryRaw<Array<{
        total: bigint;
        success: bigint;
        failure: bigint;
        timeout: bigint;
        latencyMs: number | null;
      }>>`
        SELECT
          COUNT(*)::bigint AS total,
          COUNT(*) FILTER (WHERE "success" = TRUE)::bigint AS success,
          COUNT(*) FILTER (WHERE "success" = FALSE AND COALESCE("failureReason", '') <> 'TIMEOUT')::bigint AS failure,
          COUNT(*) FILTER (WHERE COALESCE("failureReason", '') = 'TIMEOUT')::bigint AS timeout,
          AVG("latencyMs") AS "latencyMs"
        FROM "CaptchaSolverAttempt"
        WHERE "solverProvider" = 'nopecha_extension'
      `,
      this.prisma.consultationEvidence.count({
        where: {
          evidenceType: "HTML_DUAM_CAPTURED"
        }
      }),
      this.prisma.consultationEvidence.count({
        where: {
          evidenceType: "PDF_CAPTURED"
        }
      }),
    ]);

    return [
      "# HELP consultations_total Total consultations created",
      "# TYPE consultations_total counter",
      `consultations_total ${total}`,
      "# HELP consultations_success_total Total successful consultations",
      "# TYPE consultations_success_total counter",
      `consultations_success_total ${success}`,
      "# HELP consultations_failed_total Total failed consultations",
      "# TYPE consultations_failed_total counter",
      `consultations_failed_total ${failed}`,
      "# HELP consultations_retry_total Total consultations with retries",
      "# TYPE consultations_retry_total counter",
      `consultations_retry_total ${retries}`,
      "# HELP consultation_duration_ms Average duration in milliseconds",
      "# TYPE consultation_duration_ms gauge",
      `consultation_duration_ms ${averageDuration[0]?.avg ?? 0}`,
      "# HELP active_workers Active workers seen by heartbeat",
      "# TYPE active_workers gauge",
      `active_workers ${activeWorkers}`,
      "# HELP dlq_total Total jobs currently in dead letter queue",
      "# TYPE dlq_total gauge",
      `dlq_total ${dlqCount}`,
      "# HELP provider_goiania_success_total Total successful GoiÃ¢nia consultations",
      "# TYPE provider_goiania_success_total counter",
      `provider_goiania_success_total ${goianiaSuccess}`,
      "# HELP provider_goiania_failure_total Total failed GoiÃ¢nia consultations",
      "# TYPE provider_goiania_failure_total counter",
      `provider_goiania_failure_total ${goianiaFailure}`,
      "# HELP captcha_detected_total Total GoiÃ¢nia captcha detections",
      "# TYPE captcha_detected_total counter",
      `captcha_detected_total ${captchaDetected}`,
      "# HELP browser_launch_total Total browser launches",
      "# TYPE browser_launch_total counter",
      `browser_launch_total ${browserLaunchTotal}`,
      "# HELP screenshot_capture_total Total persisted screenshots",
      "# TYPE screenshot_capture_total counter",
      `screenshot_capture_total ${screenshotCaptureTotal}`,
      "# HELP session_reuse_total Total provider session reuses",
      "# TYPE session_reuse_total counter",
      `session_reuse_total ${sessionReuseTotal}`,
      "# HELP due_date_selected_total Total due dates selected from resolved protocol",
      "# TYPE due_date_selected_total counter",
      `due_date_selected_total ${dueDateSelectedTotal}`,
      "# HELP due_date_fallback_total Total due date local fallbacks activated",
      "# TYPE due_date_fallback_total counter",
      `due_date_fallback_total ${dueDateFallbackTotal}`,
      "# HELP captcha_solver_total Total captcha solver starts",
      "# TYPE captcha_solver_total counter",
      `captcha_solver_total ${captchaSolverTotal}`,
      "# HELP captcha_solver_success_total Total captcha solver successes",
      "# TYPE captcha_solver_success_total counter",
      `captcha_solver_success_total ${captchaSolverSuccessTotal}`,
      "# HELP captcha_solver_failure_total Total captcha solver failures",
      "# TYPE captcha_solver_failure_total counter",
      `captcha_solver_failure_total ${captchaSolverFailureTotal}`,
      "# HELP captcha_solver_timeout_total Total captcha solver timeouts",
      "# TYPE captcha_solver_timeout_total counter",
      `captcha_solver_timeout_total ${captchaSolverTimeoutTotal}`,
      "# HELP captcha_solver_latency_ms Average captcha solver latency in milliseconds",
      "# TYPE captcha_solver_latency_ms gauge",
      `captcha_solver_latency_ms ${captchaSolverLatency[0]?.avg ?? 0}`,
      "# HELP captcha_resolution_total Total captcha resolutions attempted",
      "# TYPE captcha_resolution_total counter",
      `captcha_resolution_total ${captchaResolutionTotal}`,
      "# HELP captcha_resolution_success_total Total captcha resolutions succeeded",
      "# TYPE captcha_resolution_success_total counter",
      `captcha_resolution_success_total ${captchaResolutionSuccessTotal}`,
      "# HELP captcha_resolution_failure_total Total captcha resolutions failed",
      "# TYPE captcha_resolution_failure_total counter",
      `captcha_resolution_failure_total ${captchaResolutionFailureTotal}`,
      "# HELP captcha_token_injection_total Total captcha token injections",
      "# TYPE captcha_token_injection_total counter",
      `captcha_token_injection_total ${captchaTokenInjectionTotal}`,
      "# HELP captcha_validation_success_total Total accepted captcha validations",
      "# TYPE captcha_validation_success_total counter",
      `captcha_validation_success_total ${captchaValidationSuccessTotal}`,
      "# HELP captcha_validation_failure_total Total rejected captcha validations",
      "# TYPE captcha_validation_failure_total counter",
      `captcha_validation_failure_total ${captchaValidationFailureTotal}`,
      "# HELP manual_captcha_total Total manual captcha waits started",
      "# TYPE manual_captcha_total counter",
      `manual_captcha_total ${manualCaptchaTotal}`,
      "# HELP manual_captcha_success_total Total successful manual captcha resolutions",
      "# TYPE manual_captcha_success_total counter",
      `manual_captcha_success_total ${manualCaptchaSuccessTotal}`,
      "# HELP manual_captcha_timeout_total Total manual captcha timeouts",
      "# TYPE manual_captcha_timeout_total counter",
      `manual_captcha_timeout_total ${manualCaptchaTimeoutTotal}`,
      "# HELP manual_captcha_wait_ms Average manual captcha wait in milliseconds",
      "# TYPE manual_captcha_wait_ms gauge",
      `manual_captcha_wait_ms ${manualCaptchaWaitMs[0]?.avg ?? 0}`,
      "# HELP manual_browser_sessions_total Total headful manual browser sessions",
      "# TYPE manual_browser_sessions_total counter",
      `manual_browser_sessions_total ${manualBrowserSessionsTotal}`,
      "# HELP real_pdf_capture_total Total real PDFs captured",
      "# TYPE real_pdf_capture_total counter",
      `real_pdf_capture_total ${realPdfCaptureTotal}`,
      "# HELP real_emission_total Total real emission requests captured",
      "# TYPE real_emission_total counter",
      `real_emission_total ${realEmissionTotal}`,
      "# HELP goiania_debts_page_total Total real Goiânia debts pages reached",
      "# TYPE goiania_debts_page_total counter",
      `goiania_debts_page_total ${goianiaDebtsPageTotal}`,
      "# HELP portaltributos_consultation_total Total Goiânia PortalTributos consultations",
      "# TYPE portaltributos_consultation_total counter",
      `portaltributos_consultation_total ${goianiaSuccess + goianiaFailure}`,
      "# HELP portaltributos_consultation_success_total Total successful Goiânia PortalTributos consultations",
      "# TYPE portaltributos_consultation_success_total counter",
      `portaltributos_consultation_success_total ${goianiaSuccess}`,
      "# HELP portaltributos_consultation_failure_total Total failed Goiânia PortalTributos consultations",
      "# TYPE portaltributos_consultation_failure_total counter",
      `portaltributos_consultation_failure_total ${goianiaFailure}`,
      "# HELP duam_generation_total Total DUAM generation attempts",
      "# TYPE duam_generation_total counter",
      `duam_generation_total ${realEmissionTotal}`,
      "# HELP duam_generation_success_total Total successful DUAM generations",
      "# TYPE duam_generation_success_total counter",
      `duam_generation_success_total ${duamHtmlCaptureTotal + duamPdfCaptureTotal}`,
      "# HELP duam_generation_failure_total Total failed DUAM generations",
      "# TYPE duam_generation_failure_total counter",
      `duam_generation_failure_total ${Math.max(realEmissionTotal - (duamHtmlCaptureTotal + duamPdfCaptureTotal), 0)}`,
      "# HELP duam_html_capture_total Total final DUAM HTML captures",
      "# TYPE duam_html_capture_total counter",
      `duam_html_capture_total ${duamHtmlCaptureTotal}`,
      "# HELP duam_pdf_capture_total Total final DUAM PDF captures",
      "# TYPE duam_pdf_capture_total counter",
      `duam_pdf_capture_total ${duamPdfCaptureTotal}`,
      "# HELP nopecha_extension_total Total NopeCHA extension solve attempts",
      "# TYPE nopecha_extension_total counter",
      `nopecha_extension_total ${nopechaExtensionMetrics[0]?.total ?? 0}`,
      "# HELP nopecha_extension_success_total Total successful NopeCHA extension solves",
      "# TYPE nopecha_extension_success_total counter",
      `nopecha_extension_success_total ${nopechaExtensionMetrics[0]?.success ?? 0}`,
      "# HELP nopecha_extension_failure_total Total failed NopeCHA extension solves",
      "# TYPE nopecha_extension_failure_total counter",
      `nopecha_extension_failure_total ${nopechaExtensionMetrics[0]?.failure ?? 0}`,
      "# HELP nopecha_extension_timeout_total Total timed out NopeCHA extension solves",
      "# TYPE nopecha_extension_timeout_total counter",
      `nopecha_extension_timeout_total ${nopechaExtensionMetrics[0]?.timeout ?? 0}`,
      "# HELP nopecha_extension_latency_ms Average NopeCHA extension solve latency in milliseconds",
      "# TYPE nopecha_extension_latency_ms gauge",
      `nopecha_extension_latency_ms ${nopechaExtensionMetrics[0]?.latencyMs ?? 0}`,
      ...this.renderCaptchaProviderMetrics(captchaProviderAttempts, captchaProviderFallbacks)
    ].join("\n");
  }

  private renderCaptchaProviderMetrics(
    attempts: Array<{
      provider: string;
      municipality: string;
      latencyMs: number | null;
      status: string;
    }>,
    fallbacks: Array<{
      provider: string;
      municipality: string;
      total: bigint;
    }>
  ) {
    const lines = [
      "# HELP captcha_provider_total Total captcha provider attempts",
      "# TYPE captcha_provider_total counter",
      "# HELP captcha_provider_success_total Total captcha provider successes",
      "# TYPE captcha_provider_success_total counter",
      "# HELP captcha_provider_failure_total Total captcha provider failures",
      "# TYPE captcha_provider_failure_total counter",
      "# HELP captcha_provider_timeout_total Total captcha provider timeouts",
      "# TYPE captcha_provider_timeout_total counter",
      "# HELP captcha_provider_fallback_total Total captcha provider failovers",
      "# TYPE captcha_provider_fallback_total counter",
      "# HELP captcha_provider_latency_ms Captcha provider latency histogram",
      "# TYPE captcha_provider_latency_ms histogram"
    ];
    const buckets = [1000, 3000, 5000, 10000, 30000, 60000, 120000];
    const counters = new Map<string, number>();
    const histograms = new Map<string, { sum: number; count: number; buckets: number[] }>();

    for (const attempt of attempts) {
      const labels = `provider="${attempt.provider}",municipality="${attempt.municipality}",status="${attempt.status}"`;
      counters.set(`captcha_provider_total{${labels}}`, (counters.get(`captcha_provider_total{${labels}}`) ?? 0) + 1);

      if (attempt.status === "success") {
        counters.set(
          `captcha_provider_success_total{${labels}}`,
          (counters.get(`captcha_provider_success_total{${labels}}`) ?? 0) + 1
        );
      } else if (attempt.status === "timeout") {
        counters.set(
          `captcha_provider_timeout_total{${labels}}`,
          (counters.get(`captcha_provider_timeout_total{${labels}}`) ?? 0) + 1
        );
      } else {
        counters.set(
          `captcha_provider_failure_total{${labels}}`,
          (counters.get(`captcha_provider_failure_total{${labels}}`) ?? 0) + 1
        );
      }

      if (attempt.latencyMs === null) {
        continue;
      }

      const current = histograms.get(labels) ?? {
        sum: 0,
        count: 0,
        buckets: buckets.map(() => 0)
      };
      current.sum += attempt.latencyMs;
      current.count += 1;
      buckets.forEach((bucket, index) => {
        if (attempt.latencyMs !== null && attempt.latencyMs <= bucket) {
          current.buckets[index] += 1;
        }
      });
      histograms.set(labels, current);
    }

    for (const [metric, value] of counters.entries()) {
      lines.push(`${metric} ${value}`);
    }

    for (const fallback of fallbacks) {
      lines.push(
        `captcha_provider_fallback_total{provider="${fallback.provider}",municipality="${fallback.municipality}",status="fallback"} ${fallback.total.toString()}`
      );
    }

    for (const [labels, histogram] of histograms.entries()) {
      buckets.forEach((bucket, index) => {
        lines.push(`captcha_provider_latency_ms_bucket{${labels},le="${bucket}"} ${histogram.buckets[index]}`);
      });
      lines.push(`captcha_provider_latency_ms_bucket{${labels},le="+Inf"} ${histogram.count}`);
      lines.push(`captcha_provider_latency_ms_sum{${labels}} ${histogram.sum}`);
      lines.push(`captcha_provider_latency_ms_count{${labels}} ${histogram.count}`);
    }

    return lines;
  }
}
