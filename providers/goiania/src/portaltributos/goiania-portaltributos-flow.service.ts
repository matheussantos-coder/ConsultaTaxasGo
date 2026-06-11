import { Injectable } from "@nestjs/common";
import { ProviderExecutionContext } from "@fiscal/shared";
import { GoianiaFlowModeService } from "./goiania-flow-mode.service";

@Injectable()
export class GoianiaPortalTributosFlowService {
  constructor(private readonly flowMode: GoianiaFlowModeService) {}

  resolveMode(metadata?: Record<string, unknown>) {
    return this.flowMode.resolveMode(metadata);
  }

  buildMetadataSummary(
    context: ProviderExecutionContext,
    metadata?: Record<string, unknown>
  ) {
    return {
      goianiaFlowMode: this.resolveMode(metadata),
      municipalRegistration: context.municipalRegistration
    };
  }
}
