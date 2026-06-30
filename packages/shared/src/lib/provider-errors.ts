import { PROVIDER_ERROR_CATEGORIES, ProviderErrorCategoryValue } from "./constants";

export class MunicipalProviderError extends Error {
  constructor(
    message: string,
    public readonly category: ProviderErrorCategoryValue,
    public readonly retryable: boolean
  ) {
    super(message);
    this.name = "MunicipalProviderError";
  }
}

export class RetryableProviderError extends MunicipalProviderError {
  constructor(message: string) {
    super(message, PROVIDER_ERROR_CATEGORIES.RETRYABLE, true);
    this.name = "RetryableProviderError";
  }
}

export class ProviderWindowBusyError extends MunicipalProviderError {
  constructor(message = "GOIANIA_PROVIDER_WINDOW_BUSY") {
    super(message, PROVIDER_ERROR_CATEGORIES.RETRYABLE, true);
    this.name = "ProviderWindowBusyError";
  }
}

export class BlockedProviderError extends MunicipalProviderError {
  constructor(message: string) {
    super(message, PROVIDER_ERROR_CATEGORIES.BLOCKING, false);
    this.name = "BlockedProviderError";
  }
}

export class TimeoutProviderError extends MunicipalProviderError {
  constructor(message: string) {
    super(message, PROVIDER_ERROR_CATEGORIES.TIMEOUT, true);
    this.name = "TimeoutProviderError";
  }
}

export class AuthProviderError extends MunicipalProviderError {
  constructor(message: string) {
    super(message, PROVIDER_ERROR_CATEGORIES.AUTH, false);
    this.name = "AuthProviderError";
  }
}

export class NetworkProviderError extends MunicipalProviderError {
  constructor(message: string) {
    super(message, PROVIDER_ERROR_CATEGORIES.NETWORK, true);
    this.name = "NetworkProviderError";
  }
}

export class CaptchaRequiredProviderError extends MunicipalProviderError {
  constructor(message: string) {
    super(message, PROVIDER_ERROR_CATEGORIES.CAPTCHA_REQUIRED, false);
    this.name = "CaptchaRequiredProviderError";
  }
}

export class SessionExpiredProviderError extends MunicipalProviderError {
  constructor(message: string) {
    super(message, PROVIDER_ERROR_CATEGORIES.SESSION_EXPIRED, true);
    this.name = "SessionExpiredProviderError";
  }
}

export class PortalUnavailableProviderError extends MunicipalProviderError {
  constructor(message: string) {
    super(message, PROVIDER_ERROR_CATEGORIES.PORTAL_UNAVAILABLE, true);
    this.name = "PortalUnavailableProviderError";
  }
}

export class SelectorBrokenProviderError extends MunicipalProviderError {
  constructor(message: string) {
    super(message, PROVIDER_ERROR_CATEGORIES.SELECTOR_BROKEN, false);
    this.name = "SelectorBrokenProviderError";
  }
}

export class ParserFailureProviderError extends MunicipalProviderError {
  constructor(message: string) {
    super(message, PROVIDER_ERROR_CATEGORIES.PARSER_FAILURE, false);
    this.name = "ParserFailureProviderError";
  }
}

export class MunicipalBlockProviderError extends MunicipalProviderError {
  constructor(message: string) {
    super(message, PROVIDER_ERROR_CATEGORIES.MUNICIPAL_BLOCK, false);
    this.name = "MunicipalBlockProviderError";
  }
}
