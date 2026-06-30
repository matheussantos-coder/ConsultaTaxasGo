"use client";

import { FormEvent, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useAuthStore } from "../../stores/auth-store";
import { Badge } from "../ui/badge";
import { Button, LinkButton } from "../ui/button";
import { PageHeader } from "../ui/page-header";
import { Panel } from "../ui/panel";
import { isUsableAdminToken } from "../../stores/auth-store";
import { operationFetch } from "./operation-api";
import { formatDateTime, formatProviderLabel, formatStatusLabel, getHumanReadableOutcome } from "./operation-format";

export function OperationExecutionsPage() {
  const token = useAuthStore((state) => state.token);
  const hydrated = useAuthStore((state) => state.hydrated);
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const [filters, setFilters] = useState(() => ({
    startDate: params.get("startDate") ?? "",
    endDate: params.get("endDate") ?? "",
    providerCode: params.get("providerCode") ?? params.get("provider") ?? "",
    status: params.get("status") ?? "",
    clientName: params.get("clientName") ?? params.get("client") ?? "",
    withDebts: params.get("withDebts") ?? "",
    hasError: params.get("hasError") ?? ""
  }));

  const queryString = useMemo(() => new URLSearchParams(params.toString()).toString(), [params]);
  const query = useQuery({
    queryKey: ["operation-executions", queryString],
    queryFn: () => operationFetch<any[]>(token, `/executions?${queryString}`),
    enabled: hydrated && isUsableAdminToken(token)
  });

  const handleApply = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const next = new URLSearchParams();
    for (const [key, value] of Object.entries(filters)) {
      if (value) {
        next.set(key, value);
      }
    }
    router.replace(next.toString() ? `${pathname}?${next.toString()}` : pathname);
  };

  const handleClear = () => {
    setFilters({
      startDate: "",
      endDate: "",
      providerCode: "",
      status: "",
      clientName: "",
      withDebts: "",
      hasError: ""
    });
    router.replace(pathname);
  };

  if (query.isLoading) {
    return <p className="text-sm text-ink/70">Carregando execuções...</p>;
  }

  if (query.error) {
    return <p className="text-sm text-red-700">Falha ao carregar as execuções.</p>;
  }

  const rows = query.data ?? [];

  return (
    <section className="space-y-5">
      <PageHeader
        eyebrow="Operação"
        title="Execuções"
        description="Use esta tela para localizar rapidamente quem precisa de revisão, quem teve sucesso e o motivo de cada caso."
      />

      <Panel className="p-4 lg:p-5">
        <form onSubmit={handleApply} className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="ui-kicker">Filtros</p>
              <h2 className="mt-1 text-lg font-semibold tracking-[-0.03em] text-ink">Refinar a lista</h2>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button type="submit">Aplicar</Button>
              <Button type="button" variant="secondary" onClick={handleClear}>
                Limpar filtros
              </Button>
            </div>
          </div>

          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
            <label>
              <span className="ui-label">Data inicial</span>
              <input
                type="date"
                value={filters.startDate}
                onChange={(event) => setFilters((current) => ({ ...current, startDate: event.target.value }))}
                className="ui-input"
              />
            </label>
            <label>
              <span className="ui-label">Data final</span>
              <input
                type="date"
                value={filters.endDate}
                onChange={(event) => setFilters((current) => ({ ...current, endDate: event.target.value }))}
                className="ui-input"
              />
            </label>
            <label>
              <span className="ui-label">Prefeitura</span>
              <select
                value={filters.providerCode}
                onChange={(event) => setFilters((current) => ({ ...current, providerCode: event.target.value }))}
                className="ui-input"
              >
                <option value="">Todas</option>
                <option value="aparecida">Aparecida</option>
                <option value="goiania">Goiânia</option>
              </select>
            </label>
            <label>
              <span className="ui-label">Cliente</span>
              <input
                value={filters.clientName}
                onChange={(event) => setFilters((current) => ({ ...current, clientName: event.target.value }))}
                className="ui-input"
                placeholder="Nome do cliente"
              />
            </label>
            <label>
              <span className="ui-label">Situação técnica</span>
              <select
                value={filters.status}
                onChange={(event) => setFilters((current) => ({ ...current, status: event.target.value }))}
                className="ui-input"
              >
                <option value="">Todas</option>
                <option value="SUCCESS">Sucesso</option>
                <option value="FAILED">Falhou</option>
                <option value="TIMEOUT">Demorou demais</option>
                <option value="BLOCKED">Bloqueado</option>
                <option value="PROCESSING">Em andamento</option>
                <option value="QUEUED">Na fila</option>
              </select>
            </label>
            <label>
              <span className="ui-label">Com débitos</span>
              <select
                value={filters.withDebts}
                onChange={(event) => setFilters((current) => ({ ...current, withDebts: event.target.value }))}
                className="ui-input"
              >
                <option value="">Todos</option>
                <option value="true">Sim</option>
                <option value="false">Não</option>
              </select>
            </label>
            <label>
              <span className="ui-label">Com problema</span>
              <select
                value={filters.hasError}
                onChange={(event) => setFilters((current) => ({ ...current, hasError: event.target.value }))}
                className="ui-input"
              >
                <option value="">Todos</option>
                <option value="true">Sim</option>
                <option value="false">Não</option>
              </select>
            </label>
          </div>
        </form>
      </Panel>

      <Panel className="p-0">
        <div className="ui-table-wrap">
          <table className="ui-table min-w-[1060px]">
            <thead>
              <tr>
                <th className="min-w-[220px]">Cliente</th>
                <th className="min-w-[120px]">Prefeitura</th>
                <th className="min-w-[150px]">Inscrição</th>
                <th className="min-w-[160px]">Resultado</th>
                <th className="min-w-[300px]">Motivo</th>
                <th className="min-w-[160px]">Ação</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((item) => {
                const readable = getHumanReadableOutcome({
                  status: item.status,
                  errorCode: item.errorCode,
                  errorMessage: item.errorMessage,
                  reviewReason: item.outcomeCategory,
                  providerCode: item.providerCode,
                  hasDebts: item.debtsCount > 0
                });

                return (
                  <tr key={item.executionId}>
                    <td>
                      <div className="space-y-1">
                        <p className="font-medium text-ink">{item.clientName ?? "Cliente não informado"}</p>
                        <p className="text-xs text-ink/60">{item.startedAt ? formatDateTime(item.startedAt) : "-"}</p>
                      </div>
                    </td>
                    <td>{formatProviderLabel(item.providerCode)}</td>
                    <td>{item.identifierUsed ?? item.providerIdentifier ?? "-"}</td>
                    <td>
                      <div className="space-y-1">
                        <Badge tone={readable.severity}>{readable.title}</Badge>
                        <p className="text-xs text-ink/60">{formatStatusLabel(item.status)}</p>
                      </div>
                    </td>
                    <td className="max-w-[320px] text-sm leading-6 text-ink/75">{readable.description}</td>
                    <td>
                      <div className="ui-table-actions">
                        <LinkButton href={`/operacao/execucoes/${item.executionId}`} variant="secondary" size="sm">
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
        {!rows.length ? <div className="p-4 text-sm text-ink/60">Nenhuma execução encontrada para os filtros aplicados.</div> : null}
      </Panel>
    </section>
  );
}
