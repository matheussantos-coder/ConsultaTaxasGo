"use client";

import { useQuery } from "@tanstack/react-query";
import { isUsableAdminToken, useAuthStore } from "../../stores/auth-store";
import { Badge } from "../ui/badge";
import { Button, LinkButton } from "../ui/button";
import { PageHeader } from "../ui/page-header";
import { MetricCard } from "../ui/metric-card";
import { Panel, SoftPanel } from "../ui/panel";
import { operationFetch } from "./operation-api";
import { formatDate, formatDateTime, formatStatusLabel } from "./operation-format";

export function OperationDailyResultsPage() {
  const token = useAuthStore((state) => state.token);
  const hydrated = useAuthStore((state) => state.hydrated);
  const query = useQuery({
    queryKey: ["operation-daily-results"],
    queryFn: () => operationFetch<any[]>(token, "/daily-results"),
    enabled: hydrated && isUsableAdminToken(token)
  });

  if (query.isLoading) {
    return <p className="text-sm text-ink/70">Carregando lotes...</p>;
  }
  if (query.error) {
    return <p className="text-sm text-red-700">Falha ao carregar os lotes.</p>;
  }

  const items = query.data ?? [];

  return (
    <section className="space-y-5">
      <PageHeader
        eyebrow="Lotes"
        title="Lotes executados"
        description="Escolha um lote para ver quem teve sucesso, quem precisa de revisão manual e o que fazer agora."
      />

      {items.length ? (
        items.map((item) => (
          <Panel key={`${item.date}-${item.batchId}`} className="p-4 lg:p-5">
            <div className="flex flex-col gap-4 xl:flex-row xl:items-start xl:justify-between">
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="text-xl font-semibold tracking-[-0.03em] text-ink">
                    {formatDate(item.finishedAt || item.startedAt || item.date)}
                  </p>
                  <Badge tone="primary">Lote {item.batchId ?? "-"}</Badge>
                  <Badge tone={item.totalFailures ? "warning" : "success"}>
                    {item.totalFailures ? "Concluído com revisão" : "Concluído sem pendências"}
                  </Badge>
                </div>
                <p className="text-sm leading-6 text-ink/70">
                  Início {item.startedAt ? formatDateTime(item.startedAt) : "-"} | Fim {item.finishedAt ? formatDateTime(item.finishedAt) : "-"} | Situação {formatStatusLabel(item.status)}
                </p>
              </div>

              <div className="flex flex-wrap gap-2">
                {item.batchId ? (
                  <LinkButton href={`/operacao/lotes/${item.batchId}`} variant="primary" size="sm">
                    Abrir lote
                  </LinkButton>
                ) : (
                  <Button variant="secondary" size="sm" disabled>
                    Abrir lote
                  </Button>
                )}
              </div>
            </div>

            <div className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-5">
              <MetricCard title="Consultados" value={item.totalConsulted ?? 0} detail="Clientes processados neste lote." />
              <MetricCard title="Sucesso" value={(item.totalConsulted ?? 0) - (item.totalFailures ?? 0)} detail="Sem necessidade de revisão." />
              <MetricCard title="Revisão manual" value={item.totalFailures ?? 0} detail="Casos separados para análise." />
              <MetricCard title="Com débitos" value={item.totalWithDebts ?? 0} detail="Retornaram cobrança." />
              <MetricCard title="Sem débitos" value={item.totalWithoutDebts ?? 0} detail="Sem pendências encontradas." />
            </div>

            <div className="mt-4 grid gap-3 md:grid-cols-2">
              <SoftPanel className="p-4">
                <p className="text-sm font-semibold text-ink">Resumo para o operador</p>
                <div className="ui-summary-list mt-3">
                  <div className="ui-summary-row">
                    <span>Fluxo do lote</span>
                    <strong>Aparecida e Goiânia</strong>
                  </div>
                  <div className="ui-summary-row">
                    <span>E-mails enviados</span>
                    <strong>{item.totalEmailsSent ?? 0}</strong>
                  </div>
                  <div className="ui-summary-row">
                    <span>PDFs anexados</span>
                    <strong>{item.totalPdfsAttached ?? 0}</strong>
                  </div>
                  <div className="ui-summary-row">
                    <span>Resumo por e-mail</span>
                    <strong>{item.operationSummaryEmailSent ? "Enviado" : "Não enviado"}</strong>
                  </div>
                </div>
              </SoftPanel>

              <SoftPanel className="p-4">
                <details className="ui-disclosure">
                  <summary className="cursor-pointer text-sm font-semibold text-ink">Ver detalhes técnicos</summary>
                  <div className="mt-3 space-y-2 text-xs text-ink/60">
                    <p>dailyRunId: {item.dailyRunId ?? "-"}</p>
                    <p>jobId: {item.jobId ?? "-"}</p>
                    <p>trigger: {item.trigger ?? "-"}</p>
                    <p>Mensagem do provedor: {item.operationSummaryProviderMessageId ?? "-"}</p>
                    <p>Arquivo JSON: {item.dailyReportPath ?? "-"}</p>
                    <p>Arquivo Markdown: {item.markdownReportPath ?? "-"}</p>
                    <p>Log técnico: {item.logPath ?? "-"}</p>
                  </div>
                </details>
              </SoftPanel>
            </div>
          </Panel>
        ))
      ) : (
        <div className="ui-empty">Nenhum lote executado ainda.</div>
      )}
    </section>
  );
}
