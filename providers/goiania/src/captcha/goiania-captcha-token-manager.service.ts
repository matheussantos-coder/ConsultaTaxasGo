import { Injectable } from "@nestjs/common";

export interface GoianiaCaptchaTokenLease {
  consultationId: string;
  siteKey: string;
  token: string;
  requestId: string | null;
  issuedAt: number;
  expiresAt: number;
  injectedAt: number | null;
  consumedAt: number | null;
  valid: boolean;
  validationStatus: "PENDING" | "SUCCEEDED" | "FAILED";
}

@Injectable()
export class GoianiaCaptchaTokenManagerService {
  private readonly leases = new Map<string, GoianiaCaptchaTokenLease>();
  private readonly nowProvider: () => number;

  constructor() {
    this.nowProvider = () => Date.now();
  }

  issueToken(input: {
    consultationId: string;
    siteKey: string;
    token: string;
    requestId?: string | null;
    ttlMs?: number;
  }) {
    const issuedAt = this.nowProvider();
    const lease: GoianiaCaptchaTokenLease = {
      consultationId: input.consultationId,
      siteKey: input.siteKey,
      token: input.token,
      requestId: input.requestId ?? null,
      issuedAt,
      expiresAt: issuedAt + (input.ttlMs ?? 110_000),
      injectedAt: null,
      consumedAt: null,
      valid: true,
      validationStatus: "PENDING"
    };
    this.leases.set(input.consultationId, lease);
    return lease;
  }

  getActiveToken(consultationId: string) {
    const lease = this.leases.get(consultationId);
    if (!lease) {
      return null;
    }

    if (this.isExpired(lease)) {
      lease.valid = false;
      return null;
    }

    if (!lease.valid || lease.consumedAt) {
      return null;
    }

    return lease;
  }

  markInjected(consultationId: string) {
    const lease = this.getActiveToken(consultationId);
    if (!lease) {
      return null;
    }

    lease.injectedAt = this.nowProvider();
    return lease;
  }

  consumeToken(consultationId: string) {
    const lease = this.getActiveToken(consultationId);
    if (!lease) {
      return null;
    }

    lease.consumedAt = this.nowProvider();
    return lease;
  }

  markValidationResult(consultationId: string, succeeded: boolean) {
    const lease = this.leases.get(consultationId);
    if (!lease) {
      return null;
    }

    lease.validationStatus = succeeded ? "SUCCEEDED" : "FAILED";
    if (!succeeded) {
      lease.valid = false;
    }
    return lease;
  }

  invalidate(consultationId: string) {
    const lease = this.leases.get(consultationId);
    if (!lease) {
      return null;
    }

    lease.valid = false;
    return lease;
  }

  invalidateExpired() {
    let invalidated = 0;
    for (const lease of this.leases.values()) {
      if (this.isExpired(lease)) {
        lease.valid = false;
        invalidated += 1;
      }
    }
    return invalidated;
  }

  private isExpired(lease: GoianiaCaptchaTokenLease) {
    return this.nowProvider() >= lease.expiresAt;
  }
}
