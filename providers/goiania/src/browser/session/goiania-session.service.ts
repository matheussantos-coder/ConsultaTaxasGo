import { Inject, Injectable } from "@nestjs/common";
import { BrowserContext } from "playwright";
import {
  PROVIDER_RUNTIME_TOKEN,
  ProviderExecutionContext,
  ProviderRuntimeBridge
} from "@fiscal/shared";

interface GoianiaResolvedSessionState {
  sessionId: string | null;
  storageState?: Record<string, unknown>;
  reused: boolean;
  invalidated: boolean;
  invalidationReason?: string;
}

@Injectable()
export class GoianiaSessionService {
  constructor(
    @Inject(PROVIDER_RUNTIME_TOKEN)
    private readonly runtime: ProviderRuntimeBridge
  ) {}

  async getStorageState(context: ProviderExecutionContext) {
    const session = await this.runtime.getActiveSession(context);
    const storageState = session?.metadata?.storageState;
    const validStorageState = this.normalizeStorageState(storageState);

    if (session && !validStorageState) {
      await this.runtime.invalidateSession(
        context,
        session.id,
        "provider_session_storage_state_missing_or_invalid"
      );
    }

    return {
      sessionId: session?.id ?? null,
      storageState: validStorageState,
      reused: Boolean(validStorageState),
      invalidated: Boolean(session && !validStorageState),
      invalidationReason: session && !validStorageState
        ? "provider_session_storage_state_missing_or_invalid"
        : undefined
    } satisfies GoianiaResolvedSessionState;
  }

  async persistStorageState(context: ProviderExecutionContext, browserContext: BrowserContext) {
    const storageState = await browserContext.storageState();
    const sessionKey = `${context.providerCode}-${context.tenantId}-${context.workspaceId}`;
    return this.runtime.upsertSession(context, {
      providerCode: context.providerCode,
      sessionKey,
      status: "ACTIVE",
      metadata: {
        storageState,
        cookieCount: Array.isArray(storageState.cookies) ? storageState.cookies.length : 0,
        originCount: Array.isArray(storageState.origins) ? storageState.origins.length : 0,
        persistedAt: new Date().toISOString()
      },
      expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString()
    });
  }

  async invalidateActiveSession(context: ProviderExecutionContext, reason: string) {
    const session = await this.runtime.getActiveSession(context);
    if (!session) {
      return;
    }

    await this.runtime.invalidateSession(context, session.id, reason);
  }

  private normalizeStorageState(value: unknown) {
    if (!value || typeof value !== "object") {
      return undefined;
    }

    const candidate = value as {
      cookies?: unknown;
      origins?: unknown;
    };

    if (!Array.isArray(candidate.cookies) || !Array.isArray(candidate.origins)) {
      return undefined;
    }

    return value as Record<string, unknown>;
  }
}
