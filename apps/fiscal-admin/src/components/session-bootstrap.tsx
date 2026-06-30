"use client";

import { useEffect, useState } from "react";
import { apiBaseUrl } from "../lib/api";
import { adminDemoAuthEnabled } from "../lib/admin-auth";
import { isUsableAdminToken, useAuthStore } from "../stores/auth-store";

export function SessionBootstrap({ children }: { children: React.ReactNode }) {
  const token = useAuthStore((state) => state.token);
  const hydrated = useAuthStore((state) => state.hydrated);
  const setSession = useAuthStore((state) => state.setSession);
  const clearSession = useAuthStore((state) => state.clearSession);
  const [loading, setLoading] = useState(true);
  const hasValidToken = isUsableAdminToken(token);

  useEffect(() => {
    if (!hydrated) {
      return;
    }

    if (token && !hasValidToken) {
      clearSession();
    }

    if (hasValidToken) {
      setLoading(false);
      return;
    }

    if (!adminDemoAuthEnabled) {
      setLoading(false);
      return;
    }

    const bootstrap = async () => {
      const response = await fetch(`${apiBaseUrl}/api/v1/auth/token`, {
        method: "POST",
        headers: {
          "content-type": "application/json"
        },
        body: JSON.stringify({
          sub: "frontend-demo-user",
          email: "demo@example.com",
          tenantId: "11111111-1111-1111-1111-111111111111",
          workspaceId: "22222222-2222-2222-2222-222222222222",
          roles: ["ADMIN"]
        })
      });

      const payload = (await response.json()) as {
        accessToken: string;
        tenantId: string;
        workspaceId: string;
      };

      setSession({
        token: payload.accessToken,
        tenantId: payload.tenantId,
        workspaceId: payload.workspaceId
      });
      setLoading(false);
    };

    void bootstrap().catch(() => {
      setLoading(false);
    });
  }, [clearSession, hasValidToken, hydrated, setSession, token]);

  if (loading) {
    return (
      <div className="ui-panel flex min-h-[320px] items-center justify-center p-6 text-sm text-ink/70">
        Preparando sessão administrativa...
      </div>
    );
  }

  return <>{children}</>;
}
