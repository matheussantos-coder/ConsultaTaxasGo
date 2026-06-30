"use client";

import { useQuery } from "@tanstack/react-query";
import { useAuthStore } from "../../stores/auth-store";
import { Badge } from "../ui/badge";
import { Button, LinkButton } from "../ui/button";
import { PageHeader } from "../ui/page-header";
import { Panel } from "../ui/panel";
import { isUsableAdminToken } from "../../stores/auth-store";
import { operationFetch } from "./operation-api";
import { formatDateTime, formatProviderLabel, statusTone } from "./operation-format";

export function OperationAlertsPage() {
  const token = useAuthStore((state) => state.token);
  const hydrated = useAuthStore((state) => state.hydrated);
  const query = useQuery({
    queryKey: ["operation-alerts"],
    queryFn: () => operationFetch<any[]>(token, "/alerts"),
    enabled: hydrated && isUsableAdminToken(token)
  });

  if (query.isLoading) {
    return <p className="text-sm text-ink/70">Carregando alertas...</p>;
  }
  if (query.error) {
    return <p className="text-sm text-red-700">Falha ao carregar os alertas.</p>;
  }

  const items = query.data ?? [];

  return (
    <section className="space-y-4">
      <PageHeader
        eyebrow="Operação"
        title="Alertas"
        description="Lista operacional para triagem rápida. As ações de resolução e ignorar estão prontas visualmente, mas ainda dependem de backend."
      />

      <Panel className="p-0">
        <div className="ui-table-wrap">
          <table className="ui-table">
            <thead>
              <tr>
                <th>Data</th>
                <th>Severidade</th>
                <th>Prefeitura</th>
                <th>Cliente</th>
                <th>Erro</th>
                <th>Status</th>
                <th>Ações</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id}>
                  <td>{formatDateTime(item.date)}</td>
                  <td>
                    <Badge tone={statusTone(item.severity)}>{item.severity}</Badge>
                  </td>
                  <td>{formatProviderLabel(item.provider)}</td>
                  <td>{item.client ?? "-"}</td>
                  <td>
                    <div className="space-y-1">
                      <p className="font-medium text-ink">{item.error}</p>
                      <p className="text-xs text-ink/60">{item.action}</p>
                    </div>
                  </td>
                  <td>
                    <Badge tone="warning">{item.status}</Badge>
                  </td>
                  <td>
                    <div className="ui-table-actions">
                      {item.executionId ? (
                        <LinkButton href={`/operacao/execucoes/${item.executionId}`} variant="secondary" size="sm">
                          Ver detalhes
                        </LinkButton>
                      ) : (
                        <span className="text-xs text-ink/50">Sem execução</span>
                      )}
                      <Button variant="secondary" size="sm" disabled title="Ação ainda não disponível no backend">
                        Marcar como resolvido
                      </Button>
                      <Button variant="secondary" size="sm" disabled title="Ação ainda não disponível no backend">
                        Ignorar
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
    </section>
  );
}
