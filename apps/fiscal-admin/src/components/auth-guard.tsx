"use client";

import { useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import { adminRequireAuth } from "../lib/admin-auth";
import { isUsableAdminToken, useAuthStore } from "../stores/auth-store";

export function AuthGuard({ children }: { children: React.ReactNode }) {
  const token = useAuthStore((state) => state.token);
  const hydrated = useAuthStore((state) => state.hydrated);
  const clearSession = useAuthStore((state) => state.clearSession);
  const router = useRouter();
  const pathname = usePathname();
  const hasValidToken = isUsableAdminToken(token);

  useEffect(() => {
    if (!hydrated) {
      return;
    }

    if (token && !hasValidToken) {
      clearSession();
    }
  }, [clearSession, hasValidToken, hydrated, token]);

  useEffect(() => {
    if (!hydrated || !adminRequireAuth || hasValidToken) {
      return;
    }

    const next = pathname ? `?next=${encodeURIComponent(pathname)}` : "";
    router.replace(`/login${next}`);
  }, [hasValidToken, hydrated, pathname, router]);

  if (!hydrated) {
    return (
      <div className="ui-panel flex min-h-[320px] items-center justify-center p-6 text-sm text-ink/70">
        Validando sessao administrativa...
      </div>
    );
  }

  if (adminRequireAuth && !hasValidToken) {
    return (
      <div className="ui-panel flex min-h-[320px] items-center justify-center p-6 text-sm text-ink/70">
        Sessao autenticada obrigatoria para acessar o admin.
      </div>
    );
  }

  return <>{children}</>;
}
