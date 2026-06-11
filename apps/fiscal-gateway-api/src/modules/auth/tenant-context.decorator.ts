import { createParamDecorator, ExecutionContext } from "@nestjs/common";

export const TenantContext = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext) => {
    const request = ctx.switchToHttp().getRequest();
    return {
      tenantId: request.user?.tenantId ?? request.headers["x-tenant-id"],
      workspaceId: request.user?.workspaceId ?? request.headers["x-workspace-id"]
    };
  }
);
