import { Body, Controller, Get, Param, Post, Req, UseGuards } from "@nestjs/common";
import { USER_ROLES } from "@fiscal/shared";
import { CreateClientDto } from "../../domains/clients/dto/create-client.dto";
import { CreateClientContactDto } from "../../domains/clients/dto/create-client-contact.dto";
import { CreateClientProviderAccountDto } from "../../domains/clients/dto/create-client-provider-account.dto";
import { JwtAuthGuard } from "../auth/jwt-auth.guard";
import { Roles } from "../auth/roles.decorator";
import { RolesGuard } from "../auth/roles.guard";
import { TenantGuard } from "../auth/tenant.guard";
import { ClientsService } from "./clients.service";

@Controller("clients")
export class ClientsController {
  constructor(private readonly clientsService: ClientsService) {}

  @Post()
  @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
  @Roles(USER_ROLES.ADMIN, USER_ROLES.OPERATOR, USER_ROLES.ANALYST, USER_ROLES.SYSTEM)
  create(@Body() body: CreateClientDto, @Req() request: any) {
    return this.clientsService.create(body, {
      tenantId: request.user.tenantId,
      workspaceId: request.user.workspaceId
    });
  }

  @Get()
  @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
  @Roles(USER_ROLES.ADMIN, USER_ROLES.OPERATOR, USER_ROLES.ANALYST, USER_ROLES.SUPPORT, USER_ROLES.SYSTEM)
  list(@Req() request: any) {
    return this.clientsService.list({
      tenantId: request.user.tenantId,
      workspaceId: request.user.workspaceId
    });
  }

  @Get(":id")
  @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
  @Roles(USER_ROLES.ADMIN, USER_ROLES.OPERATOR, USER_ROLES.ANALYST, USER_ROLES.SUPPORT, USER_ROLES.SYSTEM)
  getById(@Param("id") id: string, @Req() request: any) {
    return this.clientsService.getById(id, {
      tenantId: request.user.tenantId,
      workspaceId: request.user.workspaceId
    });
  }

  @Post(":id/contacts")
  @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
  @Roles(USER_ROLES.ADMIN, USER_ROLES.OPERATOR, USER_ROLES.SYSTEM)
  addContact(@Param("id") id: string, @Body() body: CreateClientContactDto, @Req() request: any) {
    return this.clientsService.addContact(id, body, {
      tenantId: request.user.tenantId,
      workspaceId: request.user.workspaceId
    });
  }

  @Post(":id/provider-accounts")
  @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
  @Roles(USER_ROLES.ADMIN, USER_ROLES.OPERATOR, USER_ROLES.SYSTEM)
  addProviderAccount(
    @Param("id") id: string,
    @Body() body: CreateClientProviderAccountDto,
    @Req() request: any
  ) {
    return this.clientsService.addProviderAccount(id, body, {
      tenantId: request.user.tenantId,
      workspaceId: request.user.workspaceId
    });
  }
}
