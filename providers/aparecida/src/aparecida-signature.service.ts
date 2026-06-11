import { Injectable } from "@nestjs/common";
import { createHmac } from "crypto";
import { AparecidaSignatureHeaders } from "./aparecida-types";

@Injectable()
export class AparecidaSignatureService {
  isEnabled(): boolean {
    const enabled = process.env.APARECIDA_SIGNATURE_ENABLED?.trim().toLowerCase();
    return enabled === "true" && Boolean(this.getSecret());
  }

  buildHeaders(now = Date.now()): AparecidaSignatureHeaders {
    const timestamp = String(now);
    if (!this.isEnabled()) {
      return { timestamp };
    }

    return {
      timestamp,
      signature: this.generateSignature(timestamp)
    };
  }

  generateSignature(timestamp: string): string {
    const secret = this.getSecret();
    if (!secret) {
      throw new Error("APARECIDA_SIGNATURE_SECRET not configured");
    }

    return createHmac("sha256", secret)
      .update(`sig-frontend|${timestamp}`)
      .digest("base64");
  }

  private getSecret(): string | null {
    const secret = process.env.APARECIDA_SIGNATURE_SECRET?.trim();
    return secret ? secret : null;
  }
}
