import { Body, Controller, Post } from "@nestjs/common";
import { IsArray, IsEmail, IsOptional, IsString } from "class-validator";
import { JwtPrincipal } from "@fiscal/shared";
import { AuthService } from "./auth.service";

class DemoTokenDto {
  @IsString()
  sub!: string;

  @IsEmail()
  email!: string;

  @IsString()
  tenantId!: string;

  @IsString()
  workspaceId!: string;

  @IsArray()
  roles!: JwtPrincipal["roles"];
}

class PasswordLoginDto {
  @IsOptional()
  @IsString()
  username!: string;

  @IsOptional()
  @IsString()
  email?: string;

  @IsString()
  password!: string;
}

@Controller("auth")
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Post("login")
  login(@Body() body: PasswordLoginDto) {
    return this.authService.loginWithPassword(body.username ?? body.email ?? "", body.password);
  }

  @Post("token")
  issueDemoToken(@Body() body: DemoTokenDto) {
    return this.authService.issueDemoToken(body);
  }
}
