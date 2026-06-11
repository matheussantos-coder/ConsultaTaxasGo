import { Injectable } from "@nestjs/common";
import { AparecidaHealthCheckResult } from "./aparecida-types";
import { AparecidaSessionService } from "./aparecida-session.service";
import { AparecidaTaxpayerService } from "./aparecida-taxpayer.service";

@Injectable()
export class AparecidaHealthService {
  constructor(
    private readonly sessionService: AparecidaSessionService,
    private readonly taxpayerService: AparecidaTaxpayerService
  ) {}

  async check(): Promise<AparecidaHealthCheckResult> {
    const session = await this.sessionService.bootstrap();
    const attributes = await this.taxpayerService.carregarAtributos();

    return {
      healthy: Boolean(session.token) && Boolean(attributes),
      session: {
        moduleCode: session.moduleCode,
        bootstrapAt: session.bootstrapAt
      },
      attributesLoaded: Boolean(attributes)
    };
  }
}
