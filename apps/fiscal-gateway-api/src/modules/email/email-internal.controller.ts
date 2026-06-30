import { Body, Controller, Headers, Param, Post, UnauthorizedException } from "@nestjs/common";
import { randomUUID } from "crypto";
import { EmailAutoDispatchService } from "./email-auto-dispatch.service";

@Controller("internal/email-dispatch")
export class EmailInternalController {
  constructor(private readonly emailAutoDispatchService: EmailAutoDispatchService) {}

  @Post("consultations/:consultationId/send-tax-email")
  async sendTaxEmail(
    @Param("consultationId") consultationId: string,
    @Headers("x-internal-api-token") token: string | undefined,
    @Body()
    body: {
      tenantId: string;
      workspaceId: string;
      dryRun?: boolean;
      trigger?: string;
    }
  ) {
    if (!token || token !== process.env.INTERNAL_API_TOKEN) {
      throw new UnauthorizedException("INVALID_INTERNAL_API_TOKEN");
    }

    return this.emailAutoDispatchService.handleConsultationCompleted({
      consultationId,
      tenantId: body.tenantId,
      workspaceId: body.workspaceId,
      correlationId: randomUUID(),
      options: {
        requireAutomationEnabled: false,
        sendEnabledOverride: body.dryRun === true ? false : true,
        simulateOnly: body.dryRun === true,
        trigger: body.trigger ?? "daily-batch"
      }
    });
  }
}
