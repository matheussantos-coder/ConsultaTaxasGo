"use client";

import { useEffect, useState } from "react";
import { apiBaseUrl } from "../lib/api";
import { adminDemoAuthEnabled } from "../lib/admin-auth";
import { useAuthStore } from "../stores/auth-store";

export function SessionBootstrap({ children }: { children: React.ReactNode }) {
  const token = useAuthStore((state) => state.token);
  const setSession = useAuthStore((state) => state.setSession);
  const [loading, setLoading] = useState(!token);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (token) {
      setLoading(false);
      return;
    }

    if (!adminDemoAuthEnabled) {
      setLoading(false);
      return;
    }

    const bootstrap = async () => {
      setError(null);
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

      if (!response.ok) {
        throw new Error(`Falha ao preparar sessao administrativa (${response.status}).`);
      }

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

    void bootstrap().catch((bootstrapError) => {
      setError(bootstrapError instanceof Error ? bootstrapError.message : "Falha ao preparar sessao administrativa.");
      setLoading(false);
    });
  }, [setSession, token]);

  if (loading) {
    return (
      <div className="flex min-h-[320px] items-center justify-center rounded-[2rem] border border-ink/10 bg-white/70 p-6 text-sm text-ink/70">
        Preparando sessao administrativa...
      </div>
    );
  }

  if (error) {
    return (
      <div role="alert" className="flex min-h-[320px] items-center justify-center rounded-[2rem] border border-red-200 bg-red-50 p-6 text-sm text-red-800">
        {error}
      </div>
    );
  }

  return <>{children}</>;
}
