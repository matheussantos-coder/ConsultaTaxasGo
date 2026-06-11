import { Injectable } from "@nestjs/common";
import { CaptchaProviderIdValue } from "@fiscal/shared";
import { CaptchaProvider } from "./captcha-provider.interface";
import { NopechaCaptchaProviderService } from "./nopecha-captcha-provider.service";
import { NopechaExtensionProviderService } from "./nopecha-extension-provider.service";
import { TwoCaptchaProviderService } from "./twocaptcha-provider.service";

@Injectable()
export class CaptchaProviderRegistryService {
  private readonly providers: Map<CaptchaProviderIdValue, CaptchaProvider>;

  constructor(
    twocaptchaProvider: TwoCaptchaProviderService,
    nopechaProvider: NopechaCaptchaProviderService,
    nopechaExtensionProvider: NopechaExtensionProviderService
  ) {
    this.providers = new Map<CaptchaProviderIdValue, CaptchaProvider>([
      [twocaptchaProvider.id, twocaptchaProvider],
      [nopechaProvider.id, nopechaProvider],
      [nopechaExtensionProvider.id, nopechaExtensionProvider]
    ]);
  }

  get(providerId: CaptchaProviderIdValue) {
    const provider = this.providers.get(providerId);
    if (!provider) {
      throw new Error(`Captcha provider nao registrado: ${providerId}`);
    }
    return provider;
  }

  list() {
    return [...this.providers.values()];
  }
}
