import { Controller, Get, Req, UseGuards } from "@nestjs/common";
import { USER_ROLES } from "@fiscal/shared";
import { JwtAuthGuard } from "../auth/jwt-auth.guard";
import { Roles } from "../auth/roles.decorator";
import { RolesGuard } from "../auth/roles.guard";
import { TenantGuard } from "../auth/tenant.guard";
import { OperationsService } from "./operations.service";

@Controller("operations")
@UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
export class OperationsController {
  constructor(private readonly operationsService: OperationsService) {}

  @Get("summary")
  @Roles(USER_ROLES.ADMIN, USER_ROLES.OPERATOR, USER_ROLES.ANALYST, USER_ROLES.SUPPORT, USER_ROLES.SYSTEM)
  getSummary(@Req() request: any) {
    return this.operationsService.getSummary(request.user.tenantId, request.user.workspaceId);
  }
}
