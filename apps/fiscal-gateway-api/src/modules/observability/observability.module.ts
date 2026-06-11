import { Global, Module } from "@nestjs/common";
import { LoggerModule } from "nestjs-pino";
import { CORRELATION_ID_HEADER } from "@fiscal/shared";
import { ExecutionEventsService } from "./execution-events.service";
import { ConsultationRealtimeService } from "../../services/realtime/consultation-realtime.service";
import { RealtimePublisherService } from "../../services/realtime/realtime-publisher.service";
import { PayloadMaskingService } from "../../services/masking/payload-masking.service";
import { MetricsService } from "../../services/metrics/metrics.service";
import { MetricsController } from "./metrics.controller";

@Global()
@Module({
  imports: [
    LoggerModule.forRoot({
      pinoHttp: {
        level: process.env.NODE_ENV === "production" ? "info" : "debug",
        messageKey: "message",
        customProps: (req) => ({
          correlationId: req.headers[CORRELATION_ID_HEADER] ?? req.id,
          tenantId: req.headers["x-tenant-id"] ?? null,
          workspaceId: req.headers["x-workspace-id"] ?? null,
          service: process.env.SERVICE_NAME_API ?? "fiscal-gateway-api"
        }),
        formatters: {
          level: (label) => ({ level: label })
        },
        redact: [
          "req.headers.authorization",
          "req.headers.cookie",
          "req.headers.x-session-id"
        ]
      }
    })
  ],
  controllers: [MetricsController],
  providers: [
    ExecutionEventsService,
    ConsultationRealtimeService,
    RealtimePublisherService,
    PayloadMaskingService,
    MetricsService
  ],
  exports: [
    LoggerModule,
    ExecutionEventsService,
    ConsultationRealtimeService,
    PayloadMaskingService,
    MetricsService
  ]
})
export class ObservabilityModule {}
