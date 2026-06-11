import { Inject, Injectable, OnModuleInit } from "@nestjs/common";
import { MUNICIPAL_PROVIDER_TOKEN, MunicipalProvider } from "@fiscal/shared";

@Injectable()
export class ProvidersRegistry implements OnModuleInit {
  private readonly registry = new Map<string, MunicipalProvider>();

  constructor(
    @Inject(MUNICIPAL_PROVIDER_TOKEN)
    private readonly providers: MunicipalProvider[]
  ) {}

  onModuleInit() {
    for (const provider of this.providers) {
      this.registry.set(provider.code, provider);
    }
  }

  get(code: string) {
    const provider = this.registry.get(code);
    if (!provider) {
      throw new Error(`Provider ${code} not registered`);
    }

    return provider;
  }
}
