import { Module } from "@nestjs/common";
import { JwtModule } from "@nestjs/jwt";
import { PassportModule } from "@nestjs/passport";
import { AuthController } from "./auth.controller";
import { AuthService } from "./auth.service";
import { JwtStrategy } from "./jwt.strategy";
import { TenantGuard } from "./tenant.guard";

const jwtSecret = process.env.JWT_SECRET?.trim();

if (!jwtSecret) {
  throw new Error("JWT_SECRET environment variable is required");
}

@Module({
  imports: [
    PassportModule,
    JwtModule.register({
      secret: jwtSecret,
      signOptions: { expiresIn: process.env.JWT_EXPIRES_IN ?? "1h" }
    })
  ],
  controllers: [AuthController],
  providers: [AuthService, JwtStrategy, TenantGuard],
  exports: [AuthService, JwtModule, TenantGuard]
})
export class AuthModule {}
