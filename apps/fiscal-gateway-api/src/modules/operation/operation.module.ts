import { Module } from "@nestjs/common";
import { OperationController } from "./operation.controller";
import { OperationService } from "./operation.service";
import { ConsultationsModule } from "../consultations/consultations.module";
import { ContactImportInternalController } from "./contact-import-internal.controller";
import { ContactImportInternalService } from "./contact-import-internal.service";
import { EmailModule } from "../email/email.module";

@Module({
  imports: [ConsultationsModule, EmailModule],
  controllers: [OperationController, ContactImportInternalController],
  providers: [OperationService, ContactImportInternalService]
})
export class OperationModule {}
