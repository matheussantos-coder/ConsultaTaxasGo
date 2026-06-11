import { Module } from "@nestjs/common";
import { ClientsModule } from "../clients/clients.module";
import { EmailController } from "./email.controller";
import { EmailAttachmentResolver } from "./email-attachment-resolver.service";
import { EmailAutoDispatchConfigService } from "./email-auto-dispatch-config.service";
import { EmailAutoDispatchService } from "./email-auto-dispatch.service";
import { EmailDispatchService } from "./email-dispatch.service";
import { EmailDispatchStatusService } from "./email-dispatch-status.service";
import { EmailDispatchSenderService } from "./email-dispatch-sender.service";
import { EmailEventService } from "./email-event.service";
import { EmailRecipientResolver } from "./email-recipient-resolver.service";
import { EmailTemplateService } from "./email-template.service";
import { LocawebSmtpClient } from "./locaweb-smtp.client";

@Module({
  imports: [ClientsModule],
  controllers: [EmailController],
  providers: [
    EmailRecipientResolver,
    EmailTemplateService,
    EmailAttachmentResolver,
    EmailAutoDispatchConfigService,
    EmailAutoDispatchService,
    EmailDispatchService,
    EmailDispatchStatusService,
    EmailDispatchSenderService,
    EmailEventService,
    LocawebSmtpClient
  ],
  exports: [
    EmailAutoDispatchConfigService,
    EmailAutoDispatchService,
    EmailDispatchService,
    EmailDispatchStatusService,
    EmailDispatchSenderService
  ]
})
export class EmailModule {}
