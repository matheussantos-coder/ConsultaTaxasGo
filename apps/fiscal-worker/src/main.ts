import "reflect-metadata";
import { Logger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { WorkerModule } from "./worker.module";
import { ConsultationProcessor } from "./processors/consultation.processor";
import { DailyBatchProcessor } from "./processors/daily-batch.processor";
import { DailyBatchScheduler } from "./schedulers/daily-batch.scheduler";
import { EmailDispatchProcessor } from "./processors/email-dispatch.processor";

async function bootstrap() {
  const app = await NestFactory.createApplicationContext(WorkerModule, {
    bufferLogs: true
  });
  const logger = new Logger("bootstrap");
  logger.log("Worker context initialized");
  app.get(ConsultationProcessor).start();
  app.get(DailyBatchProcessor).start();
  app.get(EmailDispatchProcessor).start();
  await app.get(DailyBatchScheduler).start();
}

void bootstrap();
