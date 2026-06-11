import { Injectable, UnauthorizedException } from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import { JwtPrincipal, USER_ROLES } from "@fiscal/shared";

@Injectable()
export class AuthService {
  private readonly demoAuthEnabled = (process.env.ADMIN_DEMO_AUTH_ENABLED ?? "false").trim().toLowerCase() === "true";
  private readonly requireAuth = (process.env.ADMIN_REQUIRE_AUTH ?? "true").trim().toLowerCase() !== "false";

  constructor(private readonly jwtService: JwtService) {}

  signDemoToken(payload: JwtPrincipal) {
    const jwtPayload: JwtPrincipal = {
      sub: payload.sub,
      email: payload.email,
      tenantId: payload.tenantId,
      workspaceId: payload.workspaceId,
      roles: [...payload.roles]
    };

    return {
      accessToken: this.jwtService.sign(jwtPayload),
      tenantId: jwtPayload.tenantId,
      workspaceId: jwtPayload.workspaceId
    };
  }

  loginWithPassword(username: string, password: string) {
    const configuredUsername = (process.env.ADMIN_AUTH_USERNAME ?? "").trim();
    const configuredPassword = process.env.ADMIN_AUTH_PASSWORD ?? "";

    if (!configuredUsername || !configuredPassword) {
      throw new UnauthorizedException("Admin credentials are not configured");
    }

    if (username !== configuredUsername || password !== configuredPassword) {
      throw new UnauthorizedException("Invalid admin credentials");
    }

    return this.signDemoToken({
      sub: (process.env.ADMIN_AUTH_SUB ?? "admin-user").trim(),
      email: (process.env.ADMIN_AUTH_EMAIL ?? "admin@fiscal.local").trim(),
      tenantId: (process.env.ADMIN_AUTH_TENANT_ID ?? "11111111-1111-1111-1111-111111111111").trim(),
      workspaceId: (process.env.ADMIN_AUTH_WORKSPACE_ID ?? "22222222-2222-2222-2222-222222222222").trim(),
      roles: [USER_ROLES.ADMIN]
    });
  }

  issueDemoToken(payload: JwtPrincipal) {
    if (!this.demoAuthEnabled || this.requireAuth) {
      throw new UnauthorizedException("Demo token issuance is disabled");
    }

    return this.signDemoToken(payload);
  }
}
