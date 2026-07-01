import { Module } from "@nestjs/common";
import { OperationsController } from "./operations.controller";
import { OperationsService } from "./operations.service";
import { DailyBatchOperationsService } from "./daily-batch-operations.service";

@Module({
  controllers: [OperationsController],
  providers: [OperationsService, DailyBatchOperationsService]
})
export class OperationsModule {}
