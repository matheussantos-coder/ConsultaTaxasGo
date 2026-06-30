import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { ClientsModule } from "../clients/clients.module";
import { EmailController } from "./email.controller";
import { EmailInternalController } from "./email-internal.controller";
import { EmailAutoDispatchConfigService } from "./email-auto-dispatch-config.service";
import { EmailAutoDispatchService } from "./email-auto-dispatch.service";
import { EmailAttachmentDeliveryService } from "./email-attachment-delivery.service";
import { EmailDispatchService } from "./email-dispatch.service";
import { EmailDispatchStatusService } from "./email-dispatch-status.service";
import { EmailDispatchSenderService } from "./email-dispatch-sender.service";
import { EmailEventService } from "./email-event.service";
import { EmailRecipientResolver } from "./email-recipient-resolver.service";
import { EmailTemplateService } from "./email-template.service";
import { LocawebSmtpClient } from "./locaweb-smtp.client";
import { TaxGuideAttachmentResolver } from "./tax-guide-attachment-resolver.service";

@Module({
  imports: [ClientsModule, AuthModule],
  controllers: [EmailController, EmailInternalController],
  providers: [
    EmailAttachmentDeliveryService,
    EmailRecipientResolver,
    EmailTemplateService,
    TaxGuideAttachmentResolver,
    EmailAutoDispatchConfigService,
    EmailAutoDispatchService,
    EmailDispatchService,
    EmailDispatchStatusService,
    EmailDispatchSenderService,
    EmailEventService,
    LocawebSmtpClient
  ],
  exports: [
    EmailTemplateService,
    EmailAttachmentDeliveryService,
    EmailAutoDispatchConfigService,
    EmailAutoDispatchService,
    EmailDispatchService,
    EmailDispatchStatusService,
    EmailDispatchSenderService
  ]
})
export class EmailModule {}
