import { Inject, Injectable } from "@nestjs/common";
import { Page } from "playwright";
import {
  BlockedProviderError,
  EXECUTION_EVENT_TYPES,
  GOIANIA_DUE_DATE_MODES,
  PROVIDER_RUNTIME_TOKEN,
  ProviderExecutionContext,
  ProviderRuntimeBridge,
  GoianiaDueDateModeValue,
  GoianiaDueDateSelection
} from "@fiscal/shared";
import { goianiaConsultationSelectors } from "../selectors/consultation.selectors";

interface ResolveDueDateInput {
  availableDates?: string[];
  page?: Page;
  metadata?: Record<string, unknown>;
}

interface DueDateOption {
  value: string;
  label: string;
}

@Injectable()
export class GoianiaDueDateResolverService {
  readonly paymentDateSelector = goianiaConsultationSelectors.paymentDateSelect;

  constructor(
    @Inject(PROVIDER_RUNTIME_TOKEN)
    private readonly runtime: ProviderRuntimeBridge
  ) {}

  async resolve(
    context: ProviderExecutionContext,
    input: ResolveDueDateInput
  ): Promise<GoianiaDueDateSelection> {
    const config = this.resolveConfig(input.metadata);
    const portalOptions = input.page
      ? await this.readPortalOptions(context, input.page, config)
      : [];
    const today = this.normalizeReferenceDate(new Date());
    const portalSelection = this.selectFirstValidOption(portalOptions, today);
    if (portalSelection) {
      const selection: GoianiaDueDateSelection = {
        selectedDate: portalSelection.value,
        selectedLabel: portalSelection.label,
        selectionStrategy: "FIRST_PORTAL_DROPDOWN_BUSINESS_DAY",
        source: "PORTAL_DROPDOWN",
        fallbackApplied: false,
        optionsCount: portalOptions.length
      };

      await this.runtime.emitEvent(context, {
        type: EXECUTION_EVENT_TYPES.DUE_DATE_SELECTED,
        level: "INFO",
        message: "Due date selected from portal dropdown",
        metadata: {
          selectedValue: portalSelection.value,
          selectedLabel: portalSelection.label,
          origin: "PORTAL_DROPDOWN",
          options: portalOptions,
          normalizedOptions: portalOptions
            .map((option) => this.normalizeDate(option.value) ?? this.normalizeDate(option.label))
            .filter((value): value is string => Boolean(value)),
          optionsCount: portalOptions.length,
          todayDate: this.formatDate(today),
          selectedDateIsFuture: this.isStrictlyFutureDate(portalSelection.value, today),
          mode: config.mode
        }
      });
      await this.runtime.recordMetric("due_date_selected_total");
      return selection;
    }

    if (config.mode === GOIANIA_DUE_DATE_MODES.REAL_EXECUTION) {
      await this.runtime.emitEvent(context, {
        type: EXECUTION_EVENT_TYPES.DUE_DATE_REQUIRED_FROM_PORTAL,
        level: "ERROR",
        message: "Portal due date is required before captcha resolution",
        metadata: {
          selector: this.paymentDateSelector,
          mode: config.mode,
          fallbackAllowed: config.allowLocalFallback,
          optionsCount: portalOptions.length,
          todayDate: this.formatDate(today),
          normalizedOptions: portalOptions
            .map((option) => this.normalizeDate(option.value) ?? this.normalizeDate(option.label))
            .filter((value): value is string => Boolean(value))
        }
      });
      throw new BlockedProviderError("Dropdown de data do PortalTributos vazio ou sem data futura valida em execucao real");
    }

    const availableDates = (input.availableDates ?? [])
      .map((value) => this.normalizeDate(value))
      .filter((value): value is string => Boolean(value))
      .filter((value, index, array) => array.indexOf(value) === index)
      .sort((left, right) => this.parseDate(left).getTime() - this.parseDate(right).getTime());

    const firstBusinessDay = availableDates.find((date) =>
      this.isBusinessDay(date) && this.isStrictlyFutureDate(date, today)
    );
    if (firstBusinessDay) {
      const selection: GoianiaDueDateSelection = {
        selectedDate: firstBusinessDay,
        selectionStrategy: "FIRST_AVAILABLE_BUSINESS_DAY",
        source: "WEBSERVICE",
        fallbackApplied: false,
        selectedLabel: firstBusinessDay,
        optionsCount: availableDates.length
      };

      await this.runtime.emitEvent(context, {
        type: EXECUTION_EVENT_TYPES.DUE_DATE_SELECTED,
        level: "INFO",
        message: "Due date selected from municipal data service",
        metadata: {
          ...selection,
          origin: "WEBSERVICE",
          timezone: "America/Sao_Paulo",
          selectedAt: new Date().toISOString(),
          todayDate: this.formatDate(today),
          selectedDateIsFuture: this.isStrictlyFutureDate(firstBusinessDay, today)
        }
      });
      await this.runtime.recordMetric("due_date_selected_total");
      return selection;
    }

    if (!config.allowLocalFallback) {
      await this.runtime.emitEvent(context, {
        type: EXECUTION_EVENT_TYPES.DUE_DATE_REQUIRED_FROM_PORTAL,
        level: "ERROR",
        message: "Local due date fallback is disabled for this execution mode",
        metadata: {
          mode: config.mode,
          fallbackAllowed: false,
          selector: this.paymentDateSelector,
          optionsCount: portalOptions.length
        }
      });
      throw new BlockedProviderError("Fallback local de data desabilitado para esta execucao");
    }

    const localFallback = this.computeNextBusinessDay();
    const fallbackSelection: GoianiaDueDateSelection = {
      selectedDate: localFallback,
      selectionStrategy: "LOCAL_NEXT_BUSINESS_DAY_FALLBACK",
      source: "LOCAL_FALLBACK",
      fallbackApplied: true,
      selectedLabel: localFallback,
      optionsCount: availableDates.length
    };

    await this.runtime.emitEvent(context, {
      type: EXECUTION_EVENT_TYPES.DUE_DATE_FALLBACK_ACTIVATED,
      level: "WARN",
      message: "Due date fallback activated",
      metadata: {
          ...fallbackSelection,
          origin: "LOCAL_FALLBACK",
          timezone: "America/Sao_Paulo",
          selectedAt: new Date().toISOString()
        }
    });
    await this.runtime.recordMetric("due_date_fallback_total");
    return fallbackSelection;
  }

  normalizeDate(value: string) {
    const trimmed = value.trim();
    if (/^\d{2}\/\d{2}\/\d{4}$/.test(trimmed)) {
      return trimmed;
    }

    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      const [year, month, day] = trimmed.split("-");
      return `${day}/${month}/${year}`;
    }

    return null;
  }

  computeNextBusinessDay(referenceDate = new Date()) {
    const cursor = this.normalizeReferenceDate(referenceDate);

    do {
      cursor.setDate(cursor.getDate() + 1);
    } while (cursor.getDay() === 0 || cursor.getDay() === 6);

    const day = String(cursor.getDate()).padStart(2, "0");
    const month = String(cursor.getMonth() + 1).padStart(2, "0");
    const year = cursor.getFullYear();
    return `${day}/${month}/${year}`;
  }

  private parseDate(value: string) {
    const [day, month, year] = value.split("/").map(Number);
    return new Date(year, month - 1, day, 12, 0, 0, 0);
  }

  private normalizeReferenceDate(referenceDate: Date) {
    const normalized = new Date(referenceDate);
    normalized.setHours(12, 0, 0, 0);
    return normalized;
  }

  private formatDate(value: Date) {
    const day = String(value.getDate()).padStart(2, "0");
    const month = String(value.getMonth() + 1).padStart(2, "0");
    const year = value.getFullYear();
    return `${day}/${month}/${year}`;
  }

  private isBusinessDay(value: string) {
    const date = this.parseDate(value);
    return date.getDay() !== 0 && date.getDay() !== 6;
  }

  private isStrictlyFutureDate(value: string, referenceDate: Date) {
    return this.parseDate(value).getTime() > referenceDate.getTime();
  }

  private resolveConfig(metadata?: Record<string, unknown>) {
    const modeValue = String(
      metadata?.goianiaDueDateMode ??
      process.env.GOIANIA_DUE_DATE_MODE ??
      GOIANIA_DUE_DATE_MODES.REAL_EXECUTION
    ).trim().toLowerCase();

    const mode = Object.values(GOIANIA_DUE_DATE_MODES).includes(modeValue as GoianiaDueDateModeValue)
      ? (modeValue as GoianiaDueDateModeValue)
      : null;
    if (!mode) {
      throw new BlockedProviderError(`GOIANIA_DUE_DATE_MODE invalido: ${modeValue}`);
    }

    const allowLocalFallback = this.resolveBooleanFlag(
      metadata?.allowLocalDueDateFallback,
      process.env.GOIANIA_ALLOW_LOCAL_DUE_DATE_FALLBACK,
      false
    );
    if (mode === GOIANIA_DUE_DATE_MODES.REAL_EXECUTION && allowLocalFallback) {
      throw new BlockedProviderError("GOIANIA_ALLOW_LOCAL_DUE_DATE_FALLBACK deve ser false em real_execution");
    }

    return {
      mode,
      allowLocalFallback,
      waitTimeoutMs: this.resolveNumberFlag(
        metadata?.goianiaDueDateWaitTimeoutMs,
        process.env.GOIANIA_DUE_DATE_WAIT_TIMEOUT_MS,
        30000
      ),
      pollIntervalMs: this.resolveNumberFlag(
        metadata?.goianiaDueDatePollIntervalMs,
        process.env.GOIANIA_DUE_DATE_POLL_INTERVAL_MS,
        500
      )
    };
  }

  private async readPortalOptions(
    context: ProviderExecutionContext,
    page: Page,
    config: { mode: GoianiaDueDateModeValue; allowLocalFallback: boolean; waitTimeoutMs: number; pollIntervalMs: number }
  ) {
    const deadline = Date.now() + config.waitTimeoutMs;
    let options: DueDateOption[] = [];

    while (Date.now() < deadline) {
      options = await page.evaluate((selector) => {
        const select = document.querySelector(selector) as HTMLSelectElement | null;
        if (!select) {
          return [];
        }

        return Array.from(select.options).map((option) => ({
          value: option.value.trim(),
          label: (option.textContent ?? "").trim()
        }));
      }, this.paymentDateSelector);

      const validOptions = options.filter((option) => option.value);
      if (validOptions.length > 0) {
        return validOptions;
      }

      await page.waitForTimeout(config.pollIntervalMs);
    }

    await this.runtime.emitEvent(context, {
      type: EXECUTION_EVENT_TYPES.DUE_DATE_OPTIONS_EMPTY,
      level: "WARN",
      message: "Portal due date dropdown remained empty",
      metadata: {
        selector: this.paymentDateSelector,
        timeoutMs: config.waitTimeoutMs,
        optionsCount: 0,
        mode: config.mode,
        fallbackAllowed: config.allowLocalFallback
      }
    });

    return [];
  }

  private selectFirstValidOption(options: DueDateOption[], referenceDate: Date) {
    const normalized = options
      .map((option) => ({
        ...option,
        value: this.normalizeDate(option.value) ?? this.normalizeDate(option.label) ?? ""
      }))
      .filter((option) => option.value);

    const businessDay = normalized.find((option) =>
      this.isBusinessDay(option.value) && this.isStrictlyFutureDate(option.value, referenceDate)
    );
    return businessDay ?? null;
  }

  private resolveBooleanFlag(metadataValue: unknown, envValue: string | undefined, fallback: boolean) {
    if (typeof metadataValue === "boolean") {
      return metadataValue;
    }

    if (typeof envValue === "string" && envValue.trim()) {
      return envValue.trim().toLowerCase() === "true";
    }

    return fallback;
  }

  private resolveNumberFlag(metadataValue: unknown, envValue: string | undefined, fallback: number) {
    const candidate = typeof metadataValue === "number"
      ? metadataValue
      : typeof metadataValue === "string" && metadataValue.trim()
        ? Number(metadataValue)
        : typeof envValue === "string" && envValue.trim()
          ? Number(envValue)
          : fallback;

    return Number.isFinite(candidate) && candidate > 0 ? candidate : fallback;
  }
}
