import { Inject, Injectable } from "@nestjs/common";
import {
  EXECUTION_EVENT_TYPES,
  PROVIDER_RUNTIME_TOKEN,
  ProviderExecutionContext,
  ProviderRuntimeBridge
} from "@fiscal/shared";
import { GoianiaDueDateResolverService } from "../browser/protocol/goiania-due-date-resolver.service";

@Injectable()
export class GoianiaPortalTributosDueDateService {
  constructor(
    @Inject(PROVIDER_RUNTIME_TOKEN)
    private readonly runtime: ProviderRuntimeBridge,
    private readonly resolver: GoianiaDueDateResolverService
  ) {}

  async resolve(
    context: ProviderExecutionContext,
    input: {
      page: Parameters<GoianiaDueDateResolverService["resolve"]>[1]["page"];
      metadata?: Record<string, unknown>;
    }
  ) {
    const selection = await this.resolver.resolve(context, {
      page: input.page,
      metadata: input.metadata
    });

    await this.runtime.emitEvent(context, {
      type: EXECUTION_EVENT_TYPES.PORTALTRIBUTOS_DUE_DATE_SELECTED,
      level: "INFO",
      message: "PortalTributos selected the first future valid due date",
      metadata: {
        selectedDate: selection.selectedDate,
        selectedLabel: selection.selectedLabel ?? null,
        source: selection.source,
        selectionStrategy: selection.selectionStrategy,
        fallbackApplied: selection.fallbackApplied,
        optionsCount: selection.optionsCount ?? 0
      }
    });

    return selection;
  }
}
