import { Injectable, UnauthorizedException } from "@nestjs/common";
import { PassportStrategy } from "@nestjs/passport";
import { ExtractJwt, Strategy } from "passport-jwt";
import { USER_ROLES } from "@fiscal/shared";

const jwtSecret = process.env.JWT_SECRET?.trim();

if (!jwtSecret) {
  throw new Error("JWT_SECRET environment variable is required");
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor() {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: jwtSecret
    });
  }

  validate(payload: Record<string, unknown>) {
    const validRoles = new Set(Object.values(USER_ROLES));
    const roles = Array.isArray(payload.roles) ? payload.roles : [];

    if (
      typeof payload.sub !== "string" ||
      typeof payload.email !== "string" ||
      typeof payload.tenantId !== "string" ||
      typeof payload.workspaceId !== "string" ||
      roles.length === 0 ||
      !roles.every((role) => typeof role === "string" && validRoles.has(role as never))
    ) {
      throw new UnauthorizedException("Invalid JWT principal");
    }

    return payload;
  }
}
