import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException
} from "@nestjs/common";

@Injectable()
export class TenantGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest();
    const tenantId = request.user?.tenantId;
    const workspaceId = request.user?.workspaceId;

    if (!tenantId || !workspaceId) {
      throw new UnauthorizedException("Tenant and workspace context are required");
    }

    return true;
  }
}
