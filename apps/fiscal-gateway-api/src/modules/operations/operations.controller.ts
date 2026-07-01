import { Controller, Get, Param, Post, Req, UseGuards } from "@nestjs/common";
import { USER_ROLES } from "@fiscal/shared";
import { JwtAuthGuard } from "../auth/jwt-auth.guard";
import { Roles } from "../auth/roles.decorator";
import { RolesGuard } from "../auth/roles.guard";
import { TenantGuard } from "../auth/tenant.guard";
import { OperationsService } from "./operations.service";
import { DailyBatchOperationsService } from "./daily-batch-operations.service";
import { DailyBatchSummaryEmailOperationsService } from "./daily-batch-summary-email.service";

@Controller("operations")
@UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
export class OperationsController {
  constructor(
    private readonly operationsService: OperationsService,
    private readonly dailyBatchOperationsService: DailyBatchOperationsService,
    private readonly dailyBatchSummaryEmailService: DailyBatchSummaryEmailOperationsService
  ) {}

  @Get("summary")
  @Roles(USER_ROLES.ADMIN, USER_ROLES.OPERATOR, USER_ROLES.ANALYST, USER_ROLES.SUPPORT, USER_ROLES.SYSTEM)
  getSummary(@Req() request: any) {
    return this.operationsService.getSummary(request.user.tenantId, request.user.workspaceId);
  }

  @Get("daily-batches")
  @Roles(USER_ROLES.ADMIN, USER_ROLES.OPERATOR, USER_ROLES.ANALYST, USER_ROLES.SUPPORT, USER_ROLES.SYSTEM)
  listDailyBatches(@Req() request: any) {
    return this.dailyBatchOperationsService.list(request.user.tenantId, request.user.workspaceId);
  }

  @Post("daily-batches")
  @Roles(USER_ROLES.ADMIN, USER_ROLES.OPERATOR, USER_ROLES.SYSTEM)
  startDailyBatch(@Req() request: any) {
    return this.dailyBatchOperationsService.startManual({
      tenantId: request.user.tenantId,
      workspaceId: request.user.workspaceId,
      requestedBy: request.user.sub
    });
  }

  @Post("daily-batches/:batchId/reprocess-errors")
  @Roles(USER_ROLES.ADMIN, USER_ROLES.OPERATOR, USER_ROLES.SYSTEM)
  reprocessDailyBatchErrors(@Param("batchId") batchId: string, @Req() request: any) {
    return this.dailyBatchOperationsService.reprocessErrors({
      tenantId: request.user.tenantId,
      workspaceId: request.user.workspaceId,
      batchId,
      requestedBy: request.user.sub
    });
  }

  @Post("daily-batches/:batchId/send-summary-email")
  @Roles(USER_ROLES.ADMIN, USER_ROLES.OPERATOR, USER_ROLES.SYSTEM)
  sendDailyBatchSummaryEmail(@Param("batchId") batchId: string, @Req() request: any) {
    return this.dailyBatchSummaryEmailService.send({
      batchId,
      tenantId: request.user.tenantId,
      workspaceId: request.user.workspaceId,
      requestedBy: request.user.sub
    });
  }

  @Post("daily-batch-items/:itemId/reprocess")
  @Roles(USER_ROLES.ADMIN, USER_ROLES.OPERATOR, USER_ROLES.SYSTEM)
  reprocessDailyBatchItem(@Param("itemId") itemId: string, @Req() request: any) {
    return this.dailyBatchOperationsService.reprocessItem({
      tenantId: request.user.tenantId,
      workspaceId: request.user.workspaceId,
      itemId,
      requestedBy: request.user.sub
    });
  }
}
