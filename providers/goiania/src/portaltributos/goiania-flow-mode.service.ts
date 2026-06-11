import { Injectable } from "@nestjs/common";
import {
  BlockedProviderError,
  GOIANIA_FLOW_MODES,
  GoianiaFlowModeValue
} from "@fiscal/shared";

@Injectable()
export class GoianiaFlowModeService {
  resolveMode(metadata?: Record<string, unknown>): GoianiaFlowModeValue {
    const raw = String(
      metadata?.goianiaFlowMode ??
      process.env.GOIANIA_FLOW_MODE ??
      GOIANIA_FLOW_MODES.PORTALTRIBUTOS
    ).trim().toLowerCase();

    if (!Object.values(GOIANIA_FLOW_MODES).includes(raw as GoianiaFlowModeValue)) {
      throw new BlockedProviderError(`GOIANIA_FLOW_MODE invalido: ${raw}`);
    }

    return raw as GoianiaFlowModeValue;
  }
}
