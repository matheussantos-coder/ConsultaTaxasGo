"use client";

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiBaseUrl } from "../../lib/api";
import { useAuthStore } from "../../stores/auth-store";
import { Badge } from "../ui/badge";
import { Button, LinkButton } from "../ui/button";
import { PageHeader } from "../ui/page-header";
import { Panel, SoftPanel } from "../ui/panel";
import { isUsableAdminToken } from "../../stores/auth-store";
import { operationFetch } from "./operation-api";
import {
  formatDateTime,
  formatProviderLabel,
  formatStatusLabel,
  getHumanReadableOutcome
} from "./operation-format";

type BatchItem = {
  consultationId: string;
  clientName: string | null;
  providerCode: string;
  municipalRegistration: string;
  status: string;
  operationalOutcome: string;
  errorCode: string | null;
  errorMessage: string | null;
  reviewReason: string | null;
  hasDebts: boolean;
};

type BatchData = {
  batchId: string;
  totals: {
    total: number;
    success: number;
    manualReview: number;
    blocked: number;
    providerUnavailable: number;
    retryLater: number;
    pending: number;
  };
  items: BatchItem[];
};

export function OperationDashboard() {
  const token = useAuthStore((state) => state.token);
  const hydrated = useAuthStore((state) => state.hydrated);
  const [exporting, setExporting] = useState(false);
  const dashboardQuery = useQuery({
    queryKey: ["operation-dashboard"],
    queryFn: () => operationFetch<any>(token, "/dashboard"),
    enabled: hydrated && isUsableAdminToken(token)
  });
  const dailyResultsQuery = useQuery({
    queryKey: ["operation-dashboard-daily-results"],
    queryFn: () => operationFetch<any[]>(token, "/daily-results"),
    enabled: hydrated && isUsableAdminToken(token)
  });

  const latestBatchId = dailyResultsQuery.data?.[0]?.batchId as string | undefined;
  const latestBatchQuery = useQuery({
    queryKey: ["operation-dashboard-latest-batch", latestBatchId],
    queryFn: () => operationFetch<BatchData>(token, `/batches/${encodeURIComponent(latestBatchId ?? "")}/clients?page=1&pageSize=8`),
    enabled: hydrated && isUsableAdminToken(token) && Boolean(latestBatchId)
  });

  const latestDaily = dailyResultsQuery.data?.[0] ?? null;
  const latestBatch = latestBatchQuery.data ?? null;
  const hasLatestBatch = Boolean(latestBatchId);
  const lastUpdatedLabel = useMemo(() => {
    if (!latestDaily) {
      return "Nenhum lote executado ainda.";
    }

    return latestDaily.finishedAt
      ? `Último lote concluído em ${formatDateTime(latestDaily.finishedAt)}.`
      : `Último lote iniciado em ${formatDateTime(latestDaily.startedAt ?? latestDaily.date)}.`;
  }, [latestDaily]);

  const handleExport = async () => {
    if (!isUsableAdminToken(token) || !latestBatchId) {
      return;
    }

    setExporting(true);
    try {
      const response = await fetch(
        `${apiBaseUrl}/api/v1/operation/batches/${encodeURIComponent(latestBatchId)}/clients/export.csv`,
        {
          headers: {
            authorization: `Bearer ${token}`
          }
        }
      );

      if (!response.ok) {
        throw new Error("Falha ao exportar a planilha.");
      }

      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `lote-${latestBatchId}.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
    } finally {
      setExporting(false);
    }
  };

  if (dashboardQuery.isLoading || dailyResultsQuery.isLoading) {
    return <p className="text-sm text-ink/70">Carregando painel da operação...</p>;
  }

  if (dashboardQuery.error || !dashboardQuery.data || dailyResultsQuery.error) {
    return <p className="text-sm text-red-700">Falha ao carregar o painel da operação.</p>;
  }

  const cards = dashboardQuery.data.cards;
  const mode = dashboardQuery.data.mode;
  const spotlightRows = latestBatch?.items ?? [];

  const topCards = [
    {
      title: "Sucesso",
      value: latestBatch?.totals.success ?? 0,
      detail: "Consultas concluídas automaticamente neste lote.",
      className: "border-emerald-200 bg-emerald-50/75"
    },
    {
      title: "Revisão manual",
      value: latestBatch?.totals.manualReview ?? 0,
      detail: "Casos que precisam de decisão humana.",
      className: "border-amber-200 bg-amber-50/80"
    },
    {
      title: "Bloqueados",
      value: latestBatch?.totals.blocked ?? 0,
      detail: "Clientes travados por regra operacional.",
      className: "border-slate-200 bg-slate-100/90"
    },
    {
      title: "Pendentes",
      value: latestBatch?.totals.pending ?? 0,
      detail: "Consultas que ainda não terminaram.",
      className: "border-sky-200 bg-sky-50/80"
    },
    {
      title: "Prefeitura fora do ar",
      value: latestBatch?.totals.providerUnavailable ?? 0,
      detail: "Falhas por indisponibilidade do portal.",
      className: "border-rose-200 bg-rose-50/80"
    }
  ];

  return (
    <section className="space-y-5">
      <PageHeader
        eyebrow="Operação"
        title="Painel da operação"
        description="Veja rapidamente o que deu certo, o que precisa de revisão e qual deve ser o próximo passo."
        actions={
          <>
            <Button variant="secondary" onClick={() => {
              void dashboardQuery.refetch();
              void dailyResultsQuery.refetch();
              void latestBatchQuery.refetch();
            }}>
              Atualizar
            </Button>
            <LinkButton href={hasLatestBatch ? `/operacao/lotes/${latestBatchId}` : "/operacao/lotes"} variant="primary">
              Abrir último lote
            </LinkButton>
          </>
        }
      />

      <Panel className="overflow-hidden p-0">
        <div className="bg-[linear-gradient(120deg,rgba(19,78,74,0.10),rgba(245,158,11,0.08),rgba(15,23,42,0.02))] px-5 py-5 lg:px-6">
          <div className="flex flex-col gap-5 lg:flex-row lg:items-start lg:justify-between">
            <div className="max-w-3xl space-y-3">
              <p className="ui-kicker">Produção controlada</p>
              <h2 className="text-[24px] font-semibold tracking-[-0.05em] text-ink">
                O sistema separa o que concluiu e destaca o que precisa de atenção.
              </h2>
              <p className="text-sm leading-6 text-ink/75">
                Os casos concluídos seguem normalmente. Os clientes com erro, bloqueio ou atraso ficam claros para revisão manual e nova tentativa.
              </p>
              <p className="text-sm text-ink/60">{lastUpdatedLabel}</p>
            </div>

            <div className="flex flex-wrap gap-2 lg:max-w-[360px] lg:justify-end">
              <Badge tone={mode.emailTestMode ? "warning" : "success"}>
                {mode.emailTestMode ? "Modo de teste ativo" : "Envio ativo"}
              </Badge>
              <Badge tone={mode.allowRealRecipients ? "danger" : "primary"}>
                {mode.allowRealRecipients ? "Destinatários reais liberados" : "Destinatários reais bloqueados"}
              </Badge>
              <Badge tone={mode.dailyBatchDryRun ? "warning" : "success"}>
                {mode.dailyBatchDryRun ? "Lote em simulação" : "Lote valendo"}
              </Badge>
            </div>
          </div>
        </div>
      </Panel>

      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-5">
        {topCards.map((card) => (
          <div key={card.title} className={`ui-stat-card ${card.className}`}>
            <p className="text-sm font-semibold text-ink/80">{card.title}</p>
            <p className="ui-stat-value">{card.value}</p>
            <p className="text-sm leading-5 text-ink/65">{card.detail}</p>
          </div>
        ))}
      </div>

      <Panel className="p-4">
        <div className="flex flex-wrap gap-2">
          <LinkButton
            href={hasLatestBatch ? `/operacao/lotes/${latestBatchId}?outcome=SUCCESS` : "/operacao/clientes-com-sucesso"}
            variant="secondary"
          >
            Ver sucessos
          </LinkButton>
          <LinkButton
            href={hasLatestBatch ? `/operacao/lotes/${latestBatchId}?outcome=MANUAL_REVIEW` : "/operacao/revisao-manual"}
            variant="secondary"
          >
            Ver revisão manual
          </LinkButton>
          <LinkButton
            href={hasLatestBatch ? `/operacao/lotes/${latestBatchId}?outcome=BLOCKED` : "/operacao/execucoes?status=BLOCKED"}
            variant="secondary"
          >
            Ver bloqueados
          </LinkButton>
          <Button variant="secondary" onClick={handleExport} disabled={!hasLatestBatch || exporting}>
            {exporting ? "Exportando..." : "Exportar planilha"}
          </Button>
          <LinkButton href="/operacao/lotes" variant="secondary">
            Ver lotes
          </LinkButton>
        </div>
      </Panel>

      <div className="grid gap-4 xl:grid-cols-[1.35fr_0.65fr]">
        <Panel className="p-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="ui-kicker">Casos para agir agora</p>
              <h3 className="mt-1 text-lg font-semibold tracking-[-0.03em] text-ink">Últimos clientes do lote mais recente</h3>
            </div>
            {latestBatchId ? <Badge tone="primary">Lote {latestBatchId}</Badge> : null}
          </div>

          {!hasLatestBatch ? (
            <div className="ui-empty mt-4">Nenhum lote executado ainda.</div>
          ) : (
            <div className="ui-table-wrap mt-4">
              <table className="ui-table min-w-[860px]">
                <thead>
                  <tr>
                    <th className="min-w-[220px]">Cliente</th>
                    <th className="min-w-[120px]">Prefeitura</th>
                    <th className="min-w-[150px]">Inscrição</th>
                    <th className="min-w-[150px]">Resultado</th>
                    <th className="min-w-[260px]">Motivo</th>
                    <th className="min-w-[150px]">Ação</th>
                  </tr>
                </thead>
                <tbody>
                  {spotlightRows.map((item) => {
                    const outcome = getHumanReadableOutcome(item);
                    return (
                      <tr key={item.consultationId}>
                        <td className="font-medium text-ink">{item.clientName ?? "Cliente não vinculado"}</td>
                        <td>{formatProviderLabel(item.providerCode)}</td>
                        <td>{item.municipalRegistration}</td>
                        <td>
                          <div className="space-y-1">
                            <Badge tone={outcome.severity}>{outcome.title}</Badge>
                            <p className="text-xs text-ink/60">{formatStatusLabel(item.status)}</p>
                          </div>
                        </td>
                        <td className="max-w-[320px] text-sm leading-6 text-ink/70">{outcome.description}</td>
                        <td>
                          <LinkButton href={`/operacao/execucoes/${item.consultationId}`} variant="secondary" size="sm">
                            {outcome.actionLabel}
                          </LinkButton>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Panel>

        <Panel className="p-4">
          <p className="ui-kicker">Resumo rápido</p>
          <div className="mt-3 space-y-3">
            <SoftPanel className="p-4">
              <p className="text-sm font-semibold text-ink">Último lote</p>
              <div className="ui-summary-list mt-3">
                <div className="ui-summary-row">
                  <span>Situação</span>
                  <strong>{latestDaily?.status ? formatStatusLabel(latestDaily.status) : "Sem execução"}</strong>
                </div>
                <div className="ui-summary-row">
                  <span>Clientes consultados</span>
                  <strong>{latestDaily?.totalConsulted ?? 0}</strong>
                </div>
                <div className="ui-summary-row">
                  <span>Sucesso</span>
                  <strong>{latestBatch?.totals.success ?? 0}</strong>
                </div>
                <div className="ui-summary-row">
                  <span>Revisão manual</span>
                  <strong>{latestBatch?.totals.manualReview ?? 0}</strong>
                </div>
                <div className="ui-summary-row">
                  <span>Bloqueados</span>
                  <strong>{latestBatch?.totals.blocked ?? 0}</strong>
                </div>
              </div>
            </SoftPanel>

            <SoftPanel className="p-4">
              <p className="text-sm font-semibold text-ink">Fila atual</p>
              <div className="ui-summary-list mt-3">
                <div className="ui-summary-row">
                  <span>Principal</span>
                  <strong>{cards.waitingJobs ?? 0}</strong>
                </div>
                <div className="ui-summary-row">
                  <span>E-mail</span>
                  <strong>{cards.emailWaitingJobs ?? 0}</strong>
                </div>
              </div>
            </SoftPanel>

            <SoftPanel className="p-4">
              <p className="text-sm font-semibold text-ink">Próxima execução</p>
              <p className="mt-3 text-sm leading-6 text-ink/70">
                {cards.nextExecutionAt ? formatDateTime(cards.nextExecutionAt) : "Sem horário agendado no momento."}
              </p>
            </SoftPanel>

            <SoftPanel className="p-4">
              <p className="text-sm font-semibold text-ink">Falhas do dia</p>
              <p className="mt-3 text-sm leading-6 text-ink/70">
                {cards.failuresToday ?? 0} ocorrências precisam de acompanhamento hoje.
              </p>
            </SoftPanel>
          </div>
        </Panel>
      </div>
    </section>
  );
}
