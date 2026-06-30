"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { AuthGuard } from "../../components/auth-guard";
import { SessionBootstrap } from "../../components/session-bootstrap";
import { ThemeToggle } from "../../components/theme-toggle";
import { Badge } from "../../components/ui/badge";
import { formatDateTime, formatStatusLabel } from "../../components/operation/operation-format";
import { operationFetch } from "../../components/operation/operation-api";
import { isUsableAdminToken, useAuthStore } from "../../stores/auth-store";

type NavigationItem = {
  href: string;
  label: string;
  match: (pathname: string) => boolean;
};

const navigation: NavigationItem[] = [
  { href: "/operacao", label: "Painel", match: (pathname: string) => pathname === "/operacao" },
  {
    href: "/operacao/lotes",
    label: "Lotes",
    match: (pathname: string) => pathname.startsWith("/operacao/resultados-diarios") || pathname.startsWith("/operacao/lotes")
  },
  {
    href: "/operacao/revisao-manual",
    label: "Revisão manual",
    match: (pathname: string) => pathname.startsWith("/operacao/revisao-manual")
  },
  {
    href: "/operacao/clientes-com-sucesso",
    label: "Sucessos",
    match: (pathname: string) => pathname.startsWith("/operacao/clientes-com-sucesso")
  },
  {
    href: "/operacao/execucoes",
    label: "Execuções",
    match: (pathname: string) => pathname.startsWith("/operacao/execucoes")
  },
  { href: "/operacao/email", label: "E-mail", match: (pathname: string) => pathname.startsWith("/operacao/email") }
];

const pageTitles: Record<string, { title: string; subtitle: string }> = {
  "/operacao": { title: "Painel da operação", subtitle: "Veja o que foi concluído, o que precisa de revisão e o que fazer agora." },
  "/operacao/resultados-diarios": { title: "Lotes", subtitle: "Escolha um lote para acompanhar os clientes processados." },
  "/operacao/lotes": { title: "Lotes", subtitle: "Triagem de sucesso, revisão manual, bloqueios e pendências." },
  "/operacao/revisao-manual": { title: "Revisão manual", subtitle: "Lista operacional dos casos que pedem análise humana." },
  "/operacao/clientes-com-sucesso": { title: "Clientes com sucesso", subtitle: "Consulta rápida dos clientes concluídos com sucesso." },
  "/operacao/execucoes": { title: "Execuções", subtitle: "Histórico para localizar rapidamente os casos que exigem ação." },
  "/operacao/email": { title: "E-mail operacional", subtitle: "Ajustes de e-mail e operação controlada." }
};

function resolveHeader(pathname: string) {
  for (const [route, value] of Object.entries(pageTitles)) {
    if (pathname === route || pathname.startsWith(`${route}/`)) {
      return value;
    }
  }

  return {
    title: "Fiscal Admin",
    subtitle: "Sistema operacional para consulta e acompanhamento de taxas."
  };
}

export default function ProtectedLayout({
  children
}: {
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const token = useAuthStore((state) => state.token);
  const hydrated = useAuthStore((state) => state.hydrated);
  const hasValidToken = hydrated && isUsableAdminToken(token);
  const summaryQuery = useQuery({
    queryKey: ["operation-shell-summary"],
    queryFn: () => operationFetch<any>(token, "/dashboard"),
    enabled: hasValidToken,
    staleTime: 60_000
  });
  const header = resolveHeader(pathname);
  const mode = summaryQuery.data?.mode;
  const cards = summaryQuery.data?.cards;
  const latestDaily = summaryQuery.data?.latestDailyRun ?? summaryQuery.data?.latestBatch ?? null;

  return (
    <AuthGuard>
      <SessionBootstrap>
        <div className="ui-shell">
          <aside className="ui-sidebar fixed inset-y-0 left-0 z-30 hidden w-[276px] flex-col lg:flex">
            <div className="border-b border-ink/10 px-5 py-6">
              <p className="ui-kicker">Sistema</p>
              <h1 className="mt-2 text-xl font-semibold tracking-[-0.04em] text-ink">Fiscal Admin</h1>
              <p className="mt-2 text-sm leading-6 text-ink/65">
                Painel operacional para lotes, revisões e acompanhamento das consultas.
              </p>
            </div>

            <nav className="flex-1 space-y-1.5 px-3 py-4">
              {navigation.map((item) => {
                const active = item.match(pathname);
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    className={`flex items-center rounded-2xl px-4 py-3 text-sm font-medium transition ${
                      active
                        ? "bg-ink text-white shadow-sm"
                        : "text-ink/75 hover:bg-white hover:text-ink"
                    }`}
                  >
                    {item.label}
                  </Link>
                );
              })}
            </nav>

            <div className="border-t border-ink/10 px-4 py-4">
              <div className="ui-surface-muted p-4">
                <p className="ui-kicker">Resumo rápido</p>
                <div className="ui-summary-list mt-3">
                  <div className="ui-summary-row">
                    <span>Fila principal</span>
                    <strong>{cards?.waitingJobs ?? 0}</strong>
                  </div>
                  <div className="ui-summary-row">
                    <span>Fila de e-mail</span>
                    <strong>{cards?.emailWaitingJobs ?? 0}</strong>
                  </div>
                  <div className="ui-summary-row">
                    <span>Próxima execução</span>
                    <strong className="text-right">
                      {cards?.nextExecutionAt ? formatDateTime(cards.nextExecutionAt) : "Sem horário"}
                    </strong>
                  </div>
                  <div className="ui-summary-row">
                    <span>Último lote</span>
                    <strong className="text-right">
                      {latestDaily?.status ? formatStatusLabel(latestDaily.status) : "Sem execução"}
                    </strong>
                  </div>
                </div>
              </div>
            </div>
          </aside>

          <div className="min-h-screen lg:pl-[276px]">
            <header className="ui-header sticky top-0 z-20">
              <div className="flex min-h-[72px] w-full items-center justify-between gap-4 px-4 py-3 lg:px-6">
                <div className="min-w-0">
                  <p className="text-base font-semibold tracking-[-0.02em] text-ink">{header.title}</p>
                  <p className="truncate text-sm text-ink/65">{header.subtitle}</p>
                </div>

                <div className="flex flex-wrap items-center justify-end gap-2">
                  <Badge tone={mode?.emailTestMode ? "warning" : "success"}>
                    {mode?.emailTestMode ? "Modo de teste" : "Envio ativo"}
                  </Badge>
                  <Badge tone={mode?.dailyBatchDryRun ? "warning" : "primary"}>
                    {mode?.dailyBatchDryRun ? "Lote em simulação" : "Lote valendo"}
                  </Badge>
                  <ThemeToggle />
                </div>
              </div>
            </header>

            <main className="min-h-[calc(100vh-72px)] w-full">
              <div className="mx-auto w-full max-w-[1680px] px-4 py-5 lg:px-6 lg:py-6">
                {children}
              </div>
            </main>
          </div>
        </div>
      </SessionBootstrap>
    </AuthGuard>
  );
}
