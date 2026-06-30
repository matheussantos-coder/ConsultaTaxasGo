import { Module } from "@nestjs/common";
import { AdminGoianiaBatchController } from "./admin-goiania-batch.controller";
import { AdminGoianiaBatchService } from "./admin-goiania-batch.service";
import { ConsultationsController } from "./consultations.controller";
import { ConsultationsService } from "./consultations.service";
import { ConsultationExecutionService } from "../../services/execution/consultation-execution.service";
import { ConsultationQueryService } from "../../services/execution/consultation-query.service";
import { RawPayloadPersistenceService } from "../../services/persistence/raw-payload-persistence.service";

@Module({
  controllers: [ConsultationsController, AdminGoianiaBatchController],
  providers: [
    AdminGoianiaBatchService,
    ConsultationsService,
    ConsultationExecutionService,
    ConsultationQueryService,
    RawPayloadPersistenceService
  ],
  exports: [ConsultationExecutionService, ConsultationQueryService]
})
export class ConsultationsModule {}
