import { Injectable, NotFoundException } from "@nestjs/common";

export interface ProviderAdapter {
  code: string;
  executeConsultation(input: Record<string, unknown>): Promise<Record<string, unknown>>;
}

@Injectable()
export class ProvidersService {
  private readonly registry = new Map<string, ProviderAdapter>();

  register(provider: ProviderAdapter) {
    this.registry.set(provider.code, provider);
  }

  getProvider(code: string) {
    const provider = this.registry.get(code);
    if (!provider) {
      throw new NotFoundException(`Provider ${code} not registered`);
    }

    return provider;
  }
}
