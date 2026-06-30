"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { isUsableAdminToken, useAuthStore } from "../../stores/auth-store";
import { Badge } from "../ui/badge";
import { Button, LinkButton } from "../ui/button";
import { PageHeader } from "../ui/page-header";
import { MetricCard } from "../ui/metric-card";
import { Panel, SoftPanel } from "../ui/panel";
import { operationFetch } from "./operation-api";
import { formatDateTime, formatProviderLabel, formatStatusLabel, maskDocument, maskEmail, statusTone } from "./operation-format";

export function OperationClientsPage() {
  const token = useAuthStore((state) => state.token);
  const hydrated = useAuthStore((state) => state.hydrated);
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ["operation-clients"],
    queryFn: () => operationFetch<any[]>(token, "/clients"),
    enabled: hydrated && isUsableAdminToken(token)
  });
  const summaryQuery = useQuery({
    queryKey: ["operation-clients-summary"],
    queryFn: () => operationFetch<any>(token, "/clients/summary"),
    enabled: hydrated && isUsableAdminToken(token)
  });
  const duplicatesQuery = useQuery({
    queryKey: ["operation-clients-duplicates"],
    queryFn: () => operationFetch<any>(token, "/clients/duplicates"),
    enabled: hydrated && isUsableAdminToken(token)
  });
  const statusMutation = useMutation({
    mutationFn: ({ id, active }: { id: string; active: boolean }) =>
      operationFetch<any>(token, `/clients/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ active })
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["operation-clients"] });
      await queryClient.invalidateQueries({ queryKey: ["operation-clients-summary"] });
    }
  });
  const blockDuplicatesMutation = useMutation({
    mutationFn: (clientIds: string[]) =>
      operationFetch<any>(token, "/clients/duplicates/block-test-records", {
        method: "POST",
        body: JSON.stringify({
          clientIds,
          markAsTest: true,
          reason: "Bloqueado automaticamente pela auditoria de duplicidade"
        })
      }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["operation-clients"] }),
        queryClient.invalidateQueries({ queryKey: ["operation-clients-summary"] }),
        queryClient.invalidateQueries({ queryKey: ["operation-clients-duplicates"] })
      ]);
    }
  });

  if (query.isLoading) {
    return <p className="text-sm text-ink/70">Carregando clientes...</p>;
  }

  if (query.error) {
    return <p className="text-sm text-red-700">Falha ao carregar os clientes.</p>;
  }

  const items = query.data ?? [];
  const summary = summaryQuery.data;
  const duplicateGroups = duplicatesQuery.data?.groups ?? [];
  const autoBlockClientIds = duplicateGroups.flatMap((group: any) => group.testCandidateClientIds ?? []);
  const cards = summary
    ? [
        {
          title: "Total operacional",
          value: summary.totalOperational ?? summary.total ?? 0,
          detail: "Clientes unicos operacionais ativos"
        },
        {
          title: "Somente Goiania",
          value: summary.exclusive?.onlyGoiania ?? 0,
          detail: "Clientes unicos so com conta ativa em Goiania"
        },
        {
          title: "Somente Aparecida",
          value: summary.exclusive?.onlyAparecida ?? 0,
          detail: "Clientes unicos so com conta ativa em Aparecida"
        },
        {
          title: "Goiania + Aparecida",
          value: summary.exclusive?.bothGoianiaAndAparecida ?? 0,
          detail: "Clientes unicos com conta ativa nas duas prefeituras"
        }
      ].concat(
        (summary.blocked ?? 0) + (summary.test ?? 0) > 0
          ? [
              {
                title: "Bloqueados/Teste",
                value: (summary.blocked ?? 0) + (summary.test ?? 0),
                detail: "Fora do total operacional"
              }
            ]
          : []
      )
    : [];

  return (
    <section className="space-y-4">
      <PageHeader
        eyebrow="Operacao"
        title="Clientes"
        description="Tabela operacional com foco em leitura rapida, status atual, prefeituras vinculadas e acoes principais."
        actions={
          <>
            <LinkButton href="/operacao/clientes/novo">Novo cliente</LinkButton>
            <Button variant="secondary" disabled title="Importacao ainda nao disponivel">
              Importar planilha
            </Button>
          </>
        }
      />

      {cards.length ? (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
          {cards.map((card) => (
            <MetricCard key={card.title} title={card.title} value={card.value} detail={card.detail} />
          ))}
        </div>
      ) : null}

      {summary ? (
        <Panel className="p-4">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <p className="ui-kicker">Leitura dos contadores</p>
              <h2 className="mt-1 text-base font-semibold text-ink">Clientes unicos x contas operacionais ativas</h2>
              <p className="mt-2 max-w-3xl text-sm leading-6 text-ink/70">
                Total operacional e cards "Somente ..." contam clientes unicos. Os numeros por prefeitura abaixo contam
                clientes com conta operacional ativa e podem se sobrepor.
              </p>
            </div>
            <div className="rounded-2xl border border-ink/10 bg-white px-4 py-3 text-sm text-ink/70">
              <p>Atualizado em {formatDateTime(summary.updatedAt)}</p>
            </div>
          </div>
          <div className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            <MetricCard
              title="Contas ativas de Goiania"
              value={summary.byProviderAccount?.GOIANIA ?? summary.byCity?.GOIANIA ?? 0}
              detail="Contador por conta operacional ativa"
            />
            <MetricCard
              title="Contas ativas de Aparecida"
              value={summary.byProviderAccount?.APARECIDA_DE_GOIANIA ?? summary.byCity?.APARECIDA_DE_GOIANIA ?? 0}
              detail="Contador por conta operacional ativa"
            />
            <MetricCard
              title="Sem conta alvo"
              value={summary.exclusive?.withoutTargetProviderAccount ?? 0}
              detail="Cliente operacional sem conta ativa em Goiania/Aparecida"
            />
          </div>
        </Panel>
      ) : null}

      {duplicateGroups.length ? (
        <Panel className="p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="ui-kicker">Duplicidades suspeitas</p>
              <h2 className="mt-1 text-base font-semibold text-ink">{duplicatesQuery.data.totalGroups} grupos encontrados</h2>
              <p className="mt-2 text-sm leading-6 text-ink/70">
                Registros teste/API podem ser bloqueados em lote sem exclusao fisica.
              </p>
            </div>
            <Button
              disabled={blockDuplicatesMutation.isPending || autoBlockClientIds.length === 0}
              onClick={async () => {
                if (!autoBlockClientIds.length) {
                  return;
                }
                const confirmed = window.confirm(`Bloquear ${autoBlockClientIds.length} clientes teste/API identificados?`);
                if (!confirmed) {
                  return;
                }
                try {
                  await blockDuplicatesMutation.mutateAsync(autoBlockClientIds);
                  window.alert("Clientes teste/API bloqueados.");
                } catch (error) {
                  window.alert(error instanceof Error ? error.message : "Falha ao bloquear duplicados.");
                }
              }}
            >
              {blockDuplicatesMutation.isPending ? "Bloqueando..." : "Bloquear teste/API"}
            </Button>
          </div>
          <div className="mt-4 grid gap-3 lg:grid-cols-2">
            {duplicateGroups.slice(0, 6).map((group: any) => (
              <SoftPanel key={group.groupKey} className="p-4">
                <div className="flex items-center justify-between gap-3">
                  <p className="text-sm font-semibold text-ink">{group.category}</p>
                  <Badge tone={group.category === "real-plus-test-api" ? "warning" : "muted"}>
                    {group.records.length} registros
                  </Badge>
                </div>
                <p className="mt-2 text-xs leading-5 text-ink/60">{(group.reasons ?? []).join(", ") || "Sem regra detalhada"}</p>
                <div className="mt-3 space-y-2">
                  {group.records.map((record: any) => (
                    <div key={record.id} className="rounded-2xl border border-ink/10 bg-white px-3 py-2 text-xs text-ink/70">
                      <span className="font-medium text-ink">{record.name}</span>
                      {" · "}
                      {record.documentType} {record.documentMasked}
                      {record.isTest ? " · teste" : ""}
                      {record.processingBlocked ? " · bloqueado" : ""}
                    </div>
                  ))}
                </div>
              </SoftPanel>
            ))}
          </div>
        </Panel>
      ) : null}

      <Panel className="p-0">
        <div className="ui-table-wrap">
          <table className="ui-table">
            <thead>
              <tr>
                <th>Cliente</th>
                <th>Documento</th>
                <th>Status</th>
                <th>Prefeituras</th>
                <th>Contatos</th>
                <th>Ultima consulta</th>
                <th>Acoes</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id}>
                  <td>
                    <div className="space-y-1">
                      <p className="font-medium text-ink">{item.name}</p>
                      <div className="flex flex-wrap gap-2">
                        <p className="text-xs text-ink/60">{item.receivesTaxEmails ? "Recebe comunicacoes" : "Sem envio automatico"}</p>
                        {item.isTest ? <Badge tone="warning">Teste/API</Badge> : null}
                        {item.processingBlocked ? <Badge tone="danger">Bloqueado</Badge> : null}
                      </div>
                    </div>
                  </td>
                  <td>{item.documentType} {maskDocument(item.document, item.documentType)}</td>
                  <td>
                    <Badge tone={statusTone(item.status)}>{formatStatusLabel(item.status)}</Badge>
                    <div className="mt-2 space-y-1 text-xs text-ink/60">
                      <p>{item.source ?? "sem source"}</p>
                      {item.processingBlockedReason ? <p>{item.processingBlockedReason}</p> : null}
                    </div>
                  </td>
                  <td>
                    <div className="flex flex-wrap gap-2">
                      {item.providerAccounts.length ? (
                        item.providerAccounts.map((account: any) => (
                          <Badge key={account.id} tone="primary">
                            {formatProviderLabel(account.providerCode)}
                          </Badge>
                        ))
                      ) : (
                        <span className="text-xs text-ink/60">Nenhuma prefeitura</span>
                      )}
                    </div>
                  </td>
                  <td>
                    <div className="space-y-1">
                      <p>{item.contactsActive} ativos</p>
                      <p className="text-xs text-ink/60">{item.contacts?.[0]?.email ? maskEmail(item.contacts[0].email) : "Sem contato principal"}</p>
                    </div>
                  </td>
                  <td>
                    <div className="space-y-1">
                      <p>{item.lastConsultationAt ? formatDateTime(item.lastConsultationAt) : "-"}</p>
                      <p className="text-xs text-ink/60">{formatStatusLabel(item.lastStatus)}</p>
                    </div>
                  </td>
                  <td>
                    <div className="ui-table-actions">
                      <LinkButton href={`/clientes/${item.id}`} variant="secondary" size="sm">
                        Editar
                      </LinkButton>
                      <LinkButton href={`/operacao/execucoes?client=${encodeURIComponent(item.name)}`} variant="secondary" size="sm">
                        Historico
                      </LinkButton>
                      <Button
                        disabled={statusMutation.isPending}
                        variant={item.status === "ACTIVE" ? "danger" : "secondary"}
                        size="sm"
                        className="disabled:opacity-60"
                        onClick={async () => {
                          const nextActive = item.status !== "ACTIVE";
                          const confirmed = window.confirm(`${nextActive ? "Ativar" : "Desativar"} o cliente ${item.name}?`);
                          if (!confirmed) {
                            return;
                          }

                          try {
                            await statusMutation.mutateAsync({ id: item.id, active: nextActive });
                            window.alert(`Cliente ${nextActive ? "ativado" : "desativado"} com sucesso.`);
                          } catch (error) {
                            window.alert(error instanceof Error ? error.message : "Falha ao atualizar o cliente.");
                          }
                        }}
                      >
                        {item.status === "ACTIVE" ? "Desativar" : "Ativar"}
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
