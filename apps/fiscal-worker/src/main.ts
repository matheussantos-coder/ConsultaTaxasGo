import "reflect-metadata";
import { Logger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { WorkerModule } from "./worker.module";
import { ConsultationProcessor } from "./processors/consultation.processor";

async function bootstrap() {
  const app = await NestFactory.createApplicationContext(WorkerModule, {
    bufferLogs: true
  });
  const logger = new Logger("bootstrap");
  logger.log("Worker context initialized");
  app.get(ConsultationProcessor).start();
}

void bootstrap();
