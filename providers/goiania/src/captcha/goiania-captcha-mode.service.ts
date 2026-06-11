import { Injectable } from "@nestjs/common";

export type GoianiaCaptchaMode = "automatic" | "manual_assisted";

@Injectable()
export class GoianiaCaptchaModeService {
  resolveMode(): GoianiaCaptchaMode {
    const mode = (process.env.GOIANIA_CAPTCHA_MODE ?? "automatic").trim();
    if (mode !== "automatic" && mode !== "manual_assisted") {
      throw new Error(`GOIANIA_CAPTCHA_MODE invalido: ${mode}`);
    }

    return mode;
  }

  isManualAssisted() {
    return this.resolveMode() === "manual_assisted";
  }

  manualTimeoutMs() {
    const parsed = Number(process.env.MANUAL_CAPTCHA_TIMEOUT_MS ?? "180000");
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 180_000;
  }
}
