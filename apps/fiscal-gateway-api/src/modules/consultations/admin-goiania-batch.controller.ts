import { Body, Controller, Get, Param, Post, UseGuards } from "@nestjs/common";
import { USER_ROLES } from "@fiscal/shared";
import { CreateGoianiaBatchConsultationDto } from "../../domains/consultations/dto/create-goiania-batch-consultation.dto";
import { JwtAuthGuard } from "../auth/jwt-auth.guard";
import { Roles } from "../auth/roles.decorator";
import { RolesGuard } from "../auth/roles.guard";
import { TenantGuard } from "../auth/tenant.guard";
import { AdminGoianiaBatchService } from "./admin-goiania-batch.service";

@Controller("admin/goiania/batch-consultations")
@UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
@Roles(USER_ROLES.ADMIN, USER_ROLES.SYSTEM)
export class AdminGoianiaBatchController {
  constructor(private readonly adminGoianiaBatchService: AdminGoianiaBatchService) {}

  @Post()
  create(@Body() body: CreateGoianiaBatchConsultationDto) {
    return this.adminGoianiaBatchService.createBatch(body);
  }

  @Get(":batchId")
  getById(@Param("batchId") batchId: string) {
    return this.adminGoianiaBatchService.getBatch(batchId);
  }
}
