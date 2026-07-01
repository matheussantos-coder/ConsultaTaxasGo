import "reflect-metadata";
import { Logger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { WorkerModule } from "./worker.module";
import { ConsultationProcessor } from "./processors/consultation.processor";
import { DailyBatchProcessor } from "./processors/daily-batch.processor";
import { DailyBatchSchedulerService } from "./services/daily-batch/daily-batch-scheduler.service";

async function bootstrap() {
  const app = await NestFactory.createApplicationContext(WorkerModule, {
    bufferLogs: false
  });
  const logger = new Logger("bootstrap");
  logger.log("Worker context initialized");
  app.get(ConsultationProcessor).start();
  app.get(DailyBatchProcessor).start();
  app.get(DailyBatchSchedulerService).start();
}

void bootstrap();
