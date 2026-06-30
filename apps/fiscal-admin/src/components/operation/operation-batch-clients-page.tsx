"use client";

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { apiBaseUrl } from "../../lib/api";
import { isUsableAdminToken, useAuthStore } from "../../stores/auth-store";
import { operationFetch } from "./operation-api";
import { Badge } from "../ui/badge";
import { Button, LinkButton } from "../ui/button";
import { MetricCard } from "../ui/metric-card";
import { PageHeader } from "../ui/page-header";
import { Panel, SoftPanel } from "../ui/panel";
import {
  formatDateTime,
  formatProviderLabel,
  formatStatusLabel,
  getHumanReadableOutcome
} from "./operation-format";

type OperationalOutcome =
  | "SUCCESS"
  | "MANUAL_REVIEW"
  | "BLOCKED"
  | "PROVIDER_UNAVAILABLE"
  | "RETRY_LATER"
  | "PENDING";

type BatchClientItem = {
  consultationId: string;
  clientId: string | null;
  clientName: string | null;
  providerCode: string;
  municipalRegistration: string;
  status: string;
  operationalOutcome: OperationalOutcome;
  errorCode: string | null;
  errorMessage: string | null;
  reviewReason: string | null;
  hasDebts: boolean;
  hasPdf: boolean;
  sent: boolean;
  simulatedDispatch: boolean;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
};

type BatchClientsResponse = {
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
  page: number;
  pageSize: number;
  items: BatchClientItem[];
};

const quickFilters: Array<{ label: string; value: "" | OperationalOutcome }> = [
  { label: "Todos", value: "" },
  { label: "Sucessos", value: "SUCCESS" },
  { label: "Revisão manual", value: "MANUAL_REVIEW" },
  { label: "Bloqueados", value: "BLOCKED" },
  { label: "Prefeitura fora do ar", value: "PROVIDER_UNAVAILABLE" },
  { label: "Tentar depois", value: "RETRY_LATER" },
  { label: "Pendentes", value: "PENDING" }
];

export function OperationBatchClientsPage({ batchId }: { batchId: string }) {
  const token = useAuthStore((state) => state.token);
  const hydrated = useAuthStore((state) => state.hydrated);
  const searchParams = useSearchParams();
  const pathname = usePathname();
  const router = useRouter();
  const [outcome, setOutcome] = useState<"" | OperationalOutcome>(() => {
    const value = searchParams.get("outcome");
    if (quickFilters.some((item) => item.value === value)) {
      return value as "" | OperationalOutcome;
    }
    return "";
  });
  const [provider, setProvider] = useState(searchParams.get("provider") ?? "");
  const [search, setSearch] = useState(searchParams.get("search") ?? "");
  const [page, setPage] = useState(Number(searchParams.get("page") ?? "1"));
  const [pageSize, setPageSize] = useState(Number(searchParams.get("pageSize") ?? "50"));
  const [exporting, setExporting] = useState(false);

  const queryString = useMemo(() => {
    const params = new URLSearchParams();
    if (outcome) params.set("outcome", outcome);
    if (provider) params.set("provider", provider);
    if (search.trim()) params.set("search", search.trim());
    params.set("page", String(page));
    params.set("pageSize", String(pageSize));
    return params.toString();
  }, [outcome, page, pageSize, provider, search]);

  const updateUrl = (nextValues: { outcome?: string; provider?: string; search?: string; page?: number; pageSize?: number }) => {
    const params = new URLSearchParams();
    const nextOutcome = nextValues.outcome ?? outcome;
    const nextProvider = nextValues.provider ?? provider;
    const nextSearch = nextValues.search ?? search;
    const nextPage = nextValues.page ?? page;
    const nextPageSize = nextValues.pageSize ?? pageSize;

    if (nextOutcome) params.set("outcome", nextOutcome);
    if (nextProvider) params.set("provider", nextProvider);
    if (nextSearch.trim()) params.set("search", nextSearch.trim());
    params.set("page", String(nextPage));
    params.set("pageSize", String(nextPageSize));

    router.replace(params.toString() ? `${pathname}?${params.toString()}` : pathname);
  };

  const query = useQuery({
    queryKey: ["operation-batch-clients", batchId, queryString],
    queryFn: () =>
      operationFetch<BatchClientsResponse>(
        token,
        `/batches/${encodeURIComponent(batchId)}/clients${queryString ? `?${queryString}` : ""}`
      ),
    enabled: hydrated && isUsableAdminToken(token)
  });

  const handleExport = async () => {
    if (!isUsableAdminToken(token)) {
      return;
    }

    const params = new URLSearchParams();
    if (outcome) params.set("outcome", outcome);
    if (provider) params.set("provider", provider);
    if (search.trim()) params.set("search", search.trim());

    setExporting(true);
    try {
      const response = await fetch(
        `${apiBaseUrl}/api/v1/operation/batches/${encodeURIComponent(batchId)}/clients/export.csv${params.toString() ? `?${params.toString()}` : ""}`,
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
      link.download = `lote-${batchId}.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
    } finally {
      setExporting(false);
    }
  };

  if (query.isLoading) {
    return <p className="text-sm text-ink/70">Carregando clientes do lote...</p>;
  }

  if (query.error || !query.data) {
    return <p className="text-sm text-red-700">Falha ao carregar este lote.</p>;
  }

  const data = query.data;
  const hasPreviousPage = page > 1;
  const hasNextPage = data.items.length === pageSize && data.page * data.pageSize < data.totals.total;

  return (
    <section className="space-y-5">
      <PageHeader
        eyebrow="Lote"
        title={`Lote ${batchId}`}
        description="Veja quem teve sucesso, quem precisa de revisão manual e quem ficou bloqueado."
      />

      <Panel className="p-4 lg:p-5">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="max-w-3xl">
            <p className="ui-kicker">Produção controlada</p>
            <p className="mt-2 text-sm leading-6 text-ink/70">
              Este lote já separa os resultados operacionais. A tabela abaixo foi organizada para leitura rápida, com motivo simples e detalhes técnicos só quando necessários.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={handleExport} disabled={exporting}>
              {exporting ? "Exportando..." : "Exportar planilha"}
            </Button>
            <LinkButton href="/operacao/lotes" variant="secondary">
              Voltar para lotes
            </LinkButton>
          </div>
        </div>
      </Panel>

      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-5">
        <MetricCard title="Sucesso" value={data.totals.success} detail="Concluídos automaticamente." />
        <MetricCard title="Revisão manual" value={data.totals.manualReview} detail="Precisam de decisão humana." />
        <MetricCard title="Bloqueados" value={data.totals.blocked} detail="Parados por regra ou cadastro." />
        <MetricCard title="Pendentes" value={data.totals.pending} detail="Ainda em processamento." />
        <MetricCard title="Prefeitura fora do ar" value={data.totals.providerUnavailable} detail="Portal indisponível no momento." />
      </div>

      <Panel className="p-4 lg:p-5">
        <div className="flex flex-wrap gap-2">
          {quickFilters.map((filter) => {
            const active = outcome === filter.value;
            return (
              <button
                key={filter.label}
                type="button"
                onClick={() => {
                  setOutcome(filter.value);
                  setPage(1);
                  updateUrl({ outcome: filter.value, page: 1 });
                }}
                className={active ? "ui-button ui-button-primary px-4 py-2 text-sm" : "ui-button ui-button-secondary px-4 py-2 text-sm"}
              >
                {filter.label}
              </button>
            );
          })}
        </div>

        <div className="mt-4 grid gap-3 md:grid-cols-3">
          <label>
            <span className="ui-label">Buscar cliente ou inscrição</span>
            <input
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                setPage(1);
                updateUrl({ search: event.target.value, page: 1 });
              }}
              className="ui-input"
              placeholder="Ex.: João ou 123456"
            />
          </label>
          <label>
            <span className="ui-label">Prefeitura</span>
            <select
              value={provider}
              onChange={(event) => {
                setProvider(event.target.value);
                setPage(1);
                updateUrl({ provider: event.target.value, page: 1 });
              }}
              className="ui-input"
            >
              <option value="">Todas</option>
              <option value="aparecida">Aparecida</option>
              <option value="goiania">Goiânia</option>
            </select>
          </label>
          <label>
            <span className="ui-label">Itens por página</span>
            <select
              value={pageSize}
              onChange={(event) => {
                const nextValue = Number(event.target.value);
                setPageSize(nextValue);
                setPage(1);
                updateUrl({ pageSize: nextValue, page: 1 });
              }}
              className="ui-input"
            >
              <option value={25}>25</option>
              <option value={50}>50</option>
              <option value={100}>100</option>
            </select>
          </label>
        </div>
      </Panel>

      <Panel className="p-0">
        <div className="ui-table-wrap">
          <table className="ui-table min-w-[1040px]">
            <thead>
              <tr>
                <th className="min-w-[220px]">Cliente</th>
                <th className="min-w-[120px]">Prefeitura</th>
                <th className="min-w-[150px]">Inscrição</th>
                <th className="min-w-[160px]">Resultado</th>
                <th className="min-w-[280px]">Motivo</th>
                <th className="min-w-[210px]">Detalhes técnicos</th>
                <th className="min-w-[150px]">Ação</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((item) => {
                const readable = getHumanReadableOutcome(item);
                return (
                  <tr key={item.consultationId}>
                    <td>
                      <div className="space-y-1">
                        <p className="font-medium text-ink">{item.clientName ?? "Cliente não vinculado"}</p>
                        <p className="text-xs text-ink/60">{item.createdAt ? formatDateTime(item.createdAt) : "-"}</p>
                      </div>
                    </td>
                    <td>{formatProviderLabel(item.providerCode)}</td>
                    <td>{item.municipalRegistration}</td>
                    <td>
                      <div className="space-y-1">
                        <Badge tone={readable.severity}>{readable.title}</Badge>
                        <p className="text-xs text-ink/60">{formatStatusLabel(item.status)}</p>
                      </div>
                    </td>
                    <td>
                      <p className="max-w-[320px] text-sm leading-6 text-ink/75">{readable.description}</p>
                    </td>
                    <td>
                      <details className="ui-disclosure">
                        <summary className="cursor-pointer text-xs font-semibold text-ink/70">Ver detalhes técnicos</summary>
                        <div className="mt-3 space-y-2">
                          <p className="ui-technical-text">Situação técnica: {item.status}</p>
                          <p className="ui-technical-text">Código técnico: {item.errorCode ?? "-"}</p>
                          <p className="ui-technical-text">Mensagem técnica: {item.errorMessage ?? "-"}</p>
                          <p className="ui-technical-text">Observação interna: {item.reviewReason ?? "-"}</p>
                          <p className="ui-technical-text">Início: {item.startedAt ? formatDateTime(item.startedAt) : "-"}</p>
                          <p className="ui-technical-text">Fim: {item.finishedAt ? formatDateTime(item.finishedAt) : "-"}</p>
                          <p className="ui-technical-text">Débitos encontrados: {item.hasDebts ? "Sim" : "Não"}</p>
                          <p className="ui-technical-text">PDF gerado: {item.hasPdf ? "Sim" : "Não"}</p>
                          <p className="ui-technical-text">Envio registrado: {item.sent ? "Sim" : item.simulatedDispatch ? "Simulado" : "Não"}</p>
                        </div>
                      </details>
                    </td>
                    <td>
                      <div className="ui-table-actions">
                        <LinkButton href={`/operacao/execucoes/${item.consultationId}`} variant="secondary" size="sm">
                          {readable.actionLabel}
                        </LinkButton>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {!data.items.length ? (
          <div className="p-4 text-sm text-ink/60">{resolveEmptyMessage(outcome)}</div>
        ) : null}
      </Panel>

      <SoftPanel className="flex flex-col gap-3 p-4 text-sm text-ink/70 md:flex-row md:items-center md:justify-between">
        <p>
          Página {data.page} | {data.items.length} exibidos | {data.totals.total} no total
        </p>
        <div className="flex gap-2">
          <Button
            variant="secondary"
            disabled={!hasPreviousPage}
            onClick={() => {
              const nextPage = Math.max(1, page - 1);
              setPage(nextPage);
              updateUrl({ page: nextPage });
            }}
          >
            Anterior
          </Button>
          <Button
            variant="secondary"
            disabled={!hasNextPage}
            onClick={() => {
              const nextPage = page + 1;
              setPage(nextPage);
              updateUrl({ page: nextPage });
            }}
          >
            Próxima
          </Button>
        </div>
      </SoftPanel>
    </section>
  );
}

function resolveEmptyMessage(outcome: "" | OperationalOutcome) {
  switch (outcome) {
    case "SUCCESS":
      return "Nenhum cliente foi concluído com sucesso neste lote.";
    case "MANUAL_REVIEW":
      return "Nenhum cliente precisa de revisão manual.";
    case "BLOCKED":
      return "Nenhum cliente foi bloqueado neste lote.";
    case "PROVIDER_UNAVAILABLE":
      return "Nenhuma consulta ficou parada por prefeitura fora do ar neste lote.";
    case "RETRY_LATER":
      return "Nenhum cliente está marcado para tentar novamente depois.";
    case "PENDING":
      return "Nenhum cliente está pendente neste lote.";
    default:
      return "Nenhum cliente encontrado para os filtros aplicados.";
  }
}
