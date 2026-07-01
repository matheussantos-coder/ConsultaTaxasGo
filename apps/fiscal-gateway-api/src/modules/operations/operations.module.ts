import { Module } from "@nestjs/common";
import { OperationsController } from "./operations.controller";
import { OperationsService } from "./operations.service";
import { DailyBatchOperationsService } from "./daily-batch-operations.service";
import { DailyBatchSummaryEmailOperationsService } from "./daily-batch-summary-email.service";

@Module({
  controllers: [OperationsController],
  providers: [OperationsService, DailyBatchOperationsService, DailyBatchSummaryEmailOperationsService]
})
export class OperationsModule {}
