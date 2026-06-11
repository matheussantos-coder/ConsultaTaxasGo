"use client";

import { FormEvent, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { adminDemoAuthEnabled, adminRequireAuth } from "../../lib/admin-auth";
import { apiBaseUrl } from "../../lib/api";
import { useAuthStore } from "../../stores/auth-store";

export default function LoginPage() {
  const router = useRouter();
  const token = useAuthStore((state) => state.token);
  const setSession = useAuthStore((state) => state.setSession);
  const clearSession = useAuthStore((state) => state.clearSession);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nextPath, setNextPath] = useState("/dashboard");

  useEffect(() => {
    if (typeof window !== "undefined") {
      setNextPath(new URLSearchParams(window.location.search).get("next") ?? "/dashboard");
    }
  }, []);

  useEffect(() => {
    if (!adminRequireAuth || token) {
      router.replace(nextPath);
    }
  }, [nextPath, router, token]);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitting(true);
    setError(null);

    try {
      clearSession();
      const response = await fetch(`${apiBaseUrl}/api/v1/auth/login`, {
        method: "POST",
        headers: {
          "content-type": "application/json"
        },
        body: JSON.stringify({
          username,
          password
        })
      });

      if (!response.ok) {
        throw new Error("Credenciais invalidas ou auth do admin nao configurado.");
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
      router.replace(nextPath);
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : "Falha ao autenticar.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="app-grid flex min-h-screen items-center justify-center p-6">
      <section className="w-full max-w-md rounded-[2rem] border border-ink/10 bg-white/90 p-8 shadow-xl shadow-ink/10 backdrop-blur">
        <p className="text-sm uppercase tracking-[0.3em] text-moss">Admin Access</p>
        <h1 className="mt-3 text-3xl font-semibold">Autenticacao operacional</h1>
        <p className="mt-4 text-sm text-ink/70">
          O admin exige token JWT emitido pelo backend. Sessao demo automatica: {adminDemoAuthEnabled ? "habilitada" : "desabilitada"}.
        </p>
        <form className="mt-8 space-y-4" onSubmit={handleSubmit}>
          <label className="block text-sm text-ink/80">
            Usuario
            <input
              className="mt-2 w-full rounded-2xl border border-ink/10 bg-shell px-4 py-3 outline-none transition focus:border-ember"
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              autoComplete="username"
            />
          </label>
          <label className="block text-sm text-ink/80">
            Senha
            <input
              className="mt-2 w-full rounded-2xl border border-ink/10 bg-shell px-4 py-3 outline-none transition focus:border-ember"
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete="current-password"
            />
          </label>
          {error ? <p className="text-sm text-red-700">{error}</p> : null}
          <button
            className="w-full rounded-2xl bg-ink px-4 py-3 text-sm font-medium text-white transition hover:bg-ember disabled:cursor-not-allowed disabled:opacity-60"
            type="submit"
            disabled={submitting}
          >
            {submitting ? "Autenticando..." : "Entrar"}
          </button>
        </form>
      </section>
    </main>
  );
}
