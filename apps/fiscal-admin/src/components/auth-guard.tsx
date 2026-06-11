"use client";

import { useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import { adminRequireAuth } from "../lib/admin-auth";
import { useAuthStore } from "../stores/auth-store";

export function AuthGuard({ children }: { children: React.ReactNode }) {
  const token = useAuthStore((state) => state.token);
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    if (!adminRequireAuth || token) {
      return;
    }

    const next = pathname ? `?next=${encodeURIComponent(pathname)}` : "";
    router.replace(`/login${next}`);
  }, [pathname, router, token]);

  if (adminRequireAuth && !token) {
    return (
      <div className="flex min-h-[320px] items-center justify-center rounded-[2rem] border border-ink/10 bg-white/70 p-6 text-sm text-ink/70">
        Sessao autenticada obrigatoria para acessar o admin.
      </div>
    );
  }

  return <>{children}</>;
}
