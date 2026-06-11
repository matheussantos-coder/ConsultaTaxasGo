import { Injectable } from "@nestjs/common";
import {
  ClassifiedProviderError,
  MunicipalProviderError,
  PROVIDER_ERROR_CATEGORIES
} from "@fiscal/shared";

@Injectable()
export class ProviderErrorClassifierService {
  classify(error: unknown): ClassifiedProviderError {
    if (error instanceof MunicipalProviderError) {
      return {
        category: error.category,
        retryable: error.retryable,
        reason: error.message,
        fatal: !error.retryable
      };
    }

    const message = error instanceof Error ? error.message.toLowerCase() : "unknown error";

    if (message.includes("timeout")) {
      return {
        category: PROVIDER_ERROR_CATEGORIES.TIMEOUT,
        retryable: true,
        reason: error instanceof Error ? error.message : "Timeout",
        fatal: false
      };
    }

    if (message.includes("network")) {
      return {
        category: PROVIDER_ERROR_CATEGORIES.NETWORK,
        retryable: true,
        reason: error instanceof Error ? error.message : "Network",
        fatal: false
      };
    }

    if (message.includes("captcha")) {
      return {
        category: PROVIDER_ERROR_CATEGORIES.CAPTCHA_REQUIRED,
        retryable: false,
        reason: error instanceof Error ? error.message : "Captcha required",
        fatal: true
      };
    }

    if (message.includes("portal") && message.includes("indispon")) {
      return {
        category: PROVIDER_ERROR_CATEGORIES.PORTAL_UNAVAILABLE,
        retryable: true,
        reason: error instanceof Error ? error.message : "Portal unavailable",
        fatal: false
      };
    }

    if (message.includes("selector")) {
      return {
        category: PROVIDER_ERROR_CATEGORIES.SELECTOR_BROKEN,
        retryable: false,
        reason: error instanceof Error ? error.message : "Selector broken",
        fatal: true
      };
    }

    if (message.includes("parser")) {
      return {
        category: PROVIDER_ERROR_CATEGORIES.PARSER_FAILURE,
        retryable: false,
        reason: error instanceof Error ? error.message : "Parser failure",
        fatal: true
      };
    }

    return {
      category: PROVIDER_ERROR_CATEGORIES.UNKNOWN,
      retryable: false,
      reason: error instanceof Error ? error.message : "Unknown worker error",
      fatal: true
    };
  }
}
