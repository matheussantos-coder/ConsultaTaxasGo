import { MiddlewareConsumer, Module, NestModule } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { AuthModule } from "./auth/auth.module";
import { ClientsModule } from "./clients/clients.module";
import { ConsultationsModule } from "./consultations/consultations.module";
import { EmailModule } from "./email/email.module";
import { HealthModule } from "./health/health.module";
import { ObservabilityModule } from "./observability/observability.module";
import { OperationsModule } from "./operations/operations.module";
import { PrismaModule } from "./prisma/prisma.module";
import { ProvidersModule } from "./providers/providers.module";
import { QueueModule } from "./queue/queue.module";
import { CorrelationIdMiddleware } from "./observability/correlation-id.middleware";
import { APP_FILTER } from "@nestjs/core";
import { HttpExceptionFilter } from "./observability/http-exception.filter";

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, envFilePath: [".env", "../../.env"] }),
    ObservabilityModule,
    PrismaModule,
    AuthModule,
    QueueModule,
    HealthModule,
    OperationsModule,
    ProvidersModule,
    ConsultationsModule,
    ClientsModule,
    EmailModule
  ],
  providers: [
    {
      provide: APP_FILTER,
      useClass: HttpExceptionFilter
    }
  ]
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(CorrelationIdMiddleware).forRoutes("*");
  }
}
