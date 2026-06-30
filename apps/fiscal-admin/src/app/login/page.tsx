"use client";

import { FormEvent, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { adminDemoAuthEnabled, adminRequireAuth } from "../../lib/admin-auth";
import { apiBaseUrl } from "../../lib/api";
import { ThemeToggle } from "../../components/theme-toggle";
import { isUsableAdminToken, useAuthStore } from "../../stores/auth-store";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Panel, SoftPanel } from "../../components/ui/panel";

export default function LoginPage() {
  const router = useRouter();
  const token = useAuthStore((state) => state.token);
  const hydrated = useAuthStore((state) => state.hydrated);
  const setSession = useAuthStore((state) => state.setSession);
  const clearSession = useAuthStore((state) => state.clearSession);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nextPath, setNextPath] = useState("/operacao");
  const hasValidToken = isUsableAdminToken(token);

  useEffect(() => {
    if (typeof window !== "undefined") {
      setNextPath(new URLSearchParams(window.location.search).get("next") ?? "/operacao");
    }
  }, []);

  useEffect(() => {
    if (!hydrated) {
      return;
    }

    if (token && !hasValidToken) {
      clearSession();
      return;
    }

    if (!adminRequireAuth || hasValidToken) {
      router.replace(nextPath);
    }
  }, [clearSession, hasValidToken, hydrated, nextPath, router, token]);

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
          email: username,
          password
        })
      });

      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as
          | { message?: string | { message?: string } }
          | null;
        const message =
          typeof payload?.message === "string"
            ? payload.message
            : typeof payload?.message?.message === "string"
              ? payload.message.message
              : response.status === 401
                ? "Credenciais inválidas."
                : "Falha ao autenticar na API.";
        throw new Error(message);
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
      const fallbackMessage = "Falha ao autenticar.";
      if (submitError instanceof TypeError) {
        setError("Não foi possível comunicar com a API. Verifique se a API local está no ar e se o CORS permite http://localhost:3010.");
      } else {
        setError(submitError instanceof Error ? submitError.message : fallbackMessage);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="app-grid flex min-h-screen items-center justify-center px-4 py-6 lg:px-8">
      <Panel className="w-full max-w-[1120px] overflow-hidden">
        <div className="grid lg:grid-cols-[0.95fr_1.05fr]">
          <div className="border-b border-ink/10 p-6 lg:border-b-0 lg:border-r lg:p-8">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="ui-kicker">Fiscal Admin</p>
                <h1 className="mt-3 text-[28px] font-semibold leading-tight tracking-[-0.04em] text-ink">
                  Acesso ao sistema operacional de consultas municipais.
                </h1>
              </div>
              <ThemeToggle />
            </div>

            <div className="mt-6 flex flex-wrap gap-2">
              <Badge tone={adminRequireAuth ? "primary" : "muted"}>
                {adminRequireAuth ? "Autenticação obrigatória" : "Acesso sem autenticação"}
              </Badge>
              <Badge tone={adminDemoAuthEnabled ? "warning" : "muted"}>
                {adminDemoAuthEnabled ? "Modo demonstração ativo" : "Modo demonstração desativado"}
              </Badge>
            </div>

            <div className="mt-8 grid gap-3">
              <SoftPanel className="p-4">
                <p className="ui-kicker">Objetivo</p>
                <p className="mt-2 text-sm leading-6 text-ink/70">
                  Entrar, localizar clientes, acompanhar execuções e agir sobre alertas sem ruído visual.
                </p>
              </SoftPanel>
              <SoftPanel className="p-4">
                <p className="ui-kicker">Acesso padrão</p>
                <p className="mt-2 text-sm leading-6 text-ink/70">
                  O login redireciona para <span className="font-mono text-xs">/operacao</span> para abrir o painel central da operação.
                </p>
              </SoftPanel>
            </div>
          </div>

          <div className="p-6 lg:p-8">
            <p className="ui-kicker">Entrar</p>
            <h2 className="mt-3 text-2xl font-semibold tracking-[-0.03em] text-ink">Autenticação operacional</h2>
            <p className="mt-2 text-sm leading-6 text-ink/70">
              Informe as credenciais do administrador para abrir o painel de operação.
            </p>
            <form className="mt-6 space-y-4" onSubmit={handleSubmit}>
              <label className="block text-sm text-ink/80">
                E-mail ou usuário
                <input
                  className="ui-input mt-2 w-full"
                  value={username}
                  onChange={(event) => setUsername(event.target.value)}
                  autoComplete="username"
                />
              </label>
              <label className="block text-sm text-ink/80">
                Senha
                <input
                  className="ui-input mt-2 w-full"
                  type="password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  autoComplete="current-password"
                />
              </label>
              {error ? <p className="text-sm text-red-700">{error}</p> : null}
              <Button className="w-full disabled:cursor-not-allowed disabled:opacity-60" type="submit" disabled={submitting}>
                {submitting ? "Autenticando..." : "Entrar"}
              </Button>
            </form>
          </div>
        </div>
      </Panel>
    </main>
  );
}
