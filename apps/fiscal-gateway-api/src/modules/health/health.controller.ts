import { Controller, Get } from "@nestjs/common";
import { HealthService } from "./health.service";

@Controller()
export class HealthController {
  constructor(private readonly healthService: HealthService) {}

  @Get("health")
  health() {
    return this.healthService.health();
  }

  @Get("ready")
  ready() {
    return this.healthService.ready();
  }
}
