"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { apiBaseUrl } from "../../lib/api";
import { isUsableAdminToken, useAuthStore } from "../../stores/auth-store";
import { Badge } from "../ui/badge";
import { JsonDisclosure } from "../ui/json-disclosure";
import { PageHeader } from "../ui/page-header";
import { Panel, SoftPanel } from "../ui/panel";
import { operationFetch } from "./operation-api";
import {
  describeProviderDelivery,
  formatCurrency,
  formatDateTime,
  formatProviderLabel,
  formatStatusLabel,
  getHumanReadableOutcome,
  maskEmail,
  statusTone
} from "./operation-format";

function fileLabel(path: unknown): string {
  if (typeof path !== "string" || !path.trim()) {
    return "Não informado";
  }

  const normalized = path.replace(/\\/g, "/");
  const segments = normalized.split("/").filter(Boolean);
  return segments[segments.length - 1] ?? "Arquivo";
}

export function OperationExecutionDetail({ id }: { id: string }) {
  const token = useAuthStore((state) => state.token);
  const hydrated = useAuthStore((state) => state.hydrated);
  const query = useQuery({
    queryKey: ["operation-execution", id],
    queryFn: () => operationFetch<any>(token, `/executions/${id}`),
    enabled: hydrated && isUsableAdminToken(token)
  });
  const confirmationMutation = useMutation({
    mutationFn: async (dispatchId: string) => {
      const response = await fetch(`${apiBaseUrl}/api/v1/email-dispatches/${dispatchId}/manual-confirmation`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`
        },
        body: JSON.stringify({
          inboxConfirmed: true,
          attachmentInboxConfirmed: true,
          pdfOpened: true,
          pdfCorrect: true,
          confirmedBy: "manual_user_confirmation",
          notes: "E-mail recebido no inbox de teste com PDF anexo aberto e correto."
        })
      });

      if (!response.ok) {
        const payload = (await response.json().catch(() => ({ message: "Falha ao confirmar recebimento" }))) as {
          message?: string;
        };
        throw new Error(payload.message ?? "Falha ao confirmar recebimento");
      }

      return response.json();
    },
    onSuccess: async () => {
      await query.refetch();
    }
  });

  if (query.isLoading) {
    return <p className="text-sm text-ink/70">Carregando detalhes...</p>;
  }
  if (query.error || !query.data) {
    return <p className="text-sm text-red-700">Falha ao carregar os detalhes desta execução.</p>;
  }

  const item = query.data;
  const readable = getHumanReadableOutcome({
    status: item.status,
    errorCode: item.errorCode,
    errorMessage: item.errorMessage,
    reviewReason: item.outcomeCategory,
    providerCode: item.provider?.code,
    hasDebts: item.debts.length > 0
  });
  const latestEmail = item.emailDispatches?.[0];
  const latestEmailMetadata =
    latestEmail && typeof latestEmail.metadata === "object" && latestEmail.metadata !== null ? latestEmail.metadata : {};
  const originalRecipient = maskEmail((latestEmailMetadata as Record<string, unknown>).recipientOriginal);
  const effectiveRecipient = maskEmail((latestEmailMetadata as Record<string, unknown>).recipientEffective);
  const emailDelivery = describeProviderDelivery(latestEmailMetadata as Record<string, unknown>, latestEmail?.status);
  const inboxConfirmed = latestEmailMetadata.inboxConfirmed === true;
  const attachmentInboxConfirmed = latestEmailMetadata.attachmentInboxConfirmed === true;
  const pdfOpened = latestEmailMetadata.pdfOpened === true;
  const pdfCorrect = latestEmailMetadata.pdfCorrect === true;
  const manualConfirmedAt =
    typeof latestEmailMetadata.inboxConfirmedAt === "string" ? latestEmailMetadata.inboxConfirmedAt : null;
  const canConfirmManually =
    latestEmail
    && !inboxConfirmed
    && Array.isArray((latestEmailMetadata as Record<string, unknown>).recipientEffective)
    && ((latestEmailMetadata as Record<string, unknown>).recipientEffective as unknown[]).length > 0;

  return (
    <section className="space-y-5">
      <PageHeader
        eyebrow="Execução"
        title={item.client?.name ?? "Cliente não informado"}
        description={`${formatProviderLabel(item.provider?.code ?? item.provider?.name)} | ${item.identifierUsed} | ${readable.title}`}
      />

      <div className="grid gap-4 xl:grid-cols-3">
        <Panel className="p-4 lg:p-5">
          <p className="ui-kicker">O que aconteceu</p>
          <div className="mt-3 space-y-3">
            <Badge tone={readable.severity}>{readable.title}</Badge>
            <p className="text-sm leading-6 text-ink/75">{readable.description}</p>
            <div className="ui-summary-list">
              <div className="ui-summary-row">
                <span>Prefeitura</span>
                <strong>{formatProviderLabel(item.provider?.code)}</strong>
              </div>
              <div className="ui-summary-row">
                <span>Inscrição</span>
                <strong>{item.identifierUsed}</strong>
              </div>
              <div className="ui-summary-row">
                <span>Situação técnica</span>
                <strong>{formatStatusLabel(item.status)}</strong>
              </div>
              <div className="ui-summary-row">
                <span>Início</span>
                <strong>{item.startedAt ? formatDateTime(item.startedAt) : "-"}</strong>
              </div>
              <div className="ui-summary-row">
                <span>Fim</span>
                <strong>{item.finishedAt ? formatDateTime(item.finishedAt) : "-"}</strong>
              </div>
            </div>
          </div>
        </Panel>

        <Panel className="p-4 lg:p-5">
          <p className="ui-kicker">O que fazer agora</p>
          <div className="mt-3 space-y-3 text-sm text-ink/75">
            <p>
              {readable.title === "Sucesso" && "Caso concluído. Use os arquivos abaixo se precisar conferir evidências ou envio."}
              {readable.title === "Revisão manual" && "Abra os detalhes técnicos e os arquivos para decidir como tratar este cliente."}
              {readable.title === "Bloqueado" && "Verifique o motivo do bloqueio antes de liberar uma nova tentativa."}
              {readable.title === "Prefeitura fora do ar" && "Aguarde o portal voltar e tente novamente depois."}
              {readable.title === "Tentar novamente depois" && "Este caso pode voltar para uma nova tentativa em outro momento."}
              {readable.title === "Demorou demais" && "A prefeitura levou tempo demais para responder. O ideal é tentar novamente depois."}
              {readable.title === "Erro técnico" && "Use os detalhes técnicos abaixo para decidir a próxima ação operacional."}
            </p>
            <div className="flex flex-wrap gap-2">
              {item.debts.length ? <Badge tone="warning">{item.debts.length} débito(s) encontrado(s)</Badge> : <Badge tone="muted">Sem débitos</Badge>}
              {item.pdfsCaptured.length ? <Badge tone="success">{item.pdfsCaptured.length} PDF(s) disponível(is)</Badge> : <Badge tone="muted">Sem PDF</Badge>}
              {latestEmail ? <Badge tone={statusTone(latestEmail.status)}>{formatStatusLabel(latestEmail.status)}</Badge> : <Badge tone="muted">Sem envio de e-mail</Badge>}
            </div>
          </div>
        </Panel>

        <Panel className="p-4 lg:p-5">
          <p className="ui-kicker">Envio de e-mail</p>
          <div className="mt-3 space-y-3 text-sm text-ink/75">
            <div className="ui-summary-list">
              <div className="ui-summary-row">
                <span>Situação</span>
                <strong>{formatStatusLabel(latestEmail?.status)}</strong>
              </div>
              <div className="ui-summary-row">
                <span>Entrega</span>
                <Badge tone={emailDelivery.tone}>{emailDelivery.label}</Badge>
              </div>
              <div className="ui-summary-row">
                <span>Destinatário original</span>
                <strong>{originalRecipient}</strong>
              </div>
              <div className="ui-summary-row">
                <span>Destinatário efetivo</span>
                <strong>{effectiveRecipient}</strong>
              </div>
            </div>
            <p className="text-xs leading-5 text-ink/60">{emailDelivery.detail}</p>
            <div className="flex flex-wrap gap-2 pt-1">
              {inboxConfirmed ? <Badge tone="success">Recebimento confirmado</Badge> : null}
              {attachmentInboxConfirmed ? <Badge tone="success">Anexo confirmado</Badge> : null}
              {pdfOpened ? <Badge tone="success">PDF aberto</Badge> : null}
              {pdfCorrect ? <Badge tone="success">PDF conferido</Badge> : null}
            </div>
            {manualConfirmedAt ? (
              <p className="text-xs text-ink/60">Confirmado em {formatDateTime(manualConfirmedAt)}</p>
            ) : null}
            {latestEmail ? (
              <button
                type="button"
                disabled={!canConfirmManually || confirmationMutation.isPending}
                onClick={async () => {
                  const confirmed = window.confirm(
                    "Confirme apenas se você abriu o inbox, viu o e-mail, abriu o PDF e validou que a guia está correta."
                  );
                  if (!confirmed) {
                    return;
                  }
                  await confirmationMutation.mutateAsync(latestEmail.id);
                }}
                className="ui-button ui-button-secondary mt-2 min-w-[180px] px-4 py-2 text-sm disabled:opacity-60"
              >
                {confirmationMutation.isPending ? "Confirmando..." : "Confirmar recebimento"}
              </button>
            ) : null}
          </div>
        </Panel>
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <Panel className="p-4 lg:p-5">
          <p className="ui-kicker">Débitos encontrados</p>
          <div className="mt-3 space-y-3">
            {item.debts.length ? (
              item.debts.map((debt: any) => (
                <SoftPanel key={debt.id} className="p-4">
                  <p className="text-sm font-semibold text-ink">{debt.debtReference}</p>
                  <p className="mt-2 text-sm text-ink/70">{formatCurrency(debt.totalAmount)}</p>
                </SoftPanel>
              ))
            ) : (
              <div className="ui-empty">Nenhum débito encontrado nesta execução.</div>
            )}
          </div>
        </Panel>

        <Panel className="p-4 lg:p-5">
          <p className="ui-kicker">Arquivos disponíveis</p>
          <div className="mt-3 space-y-3">
            <SoftPanel className="p-4">
              <p className="text-sm font-semibold text-ink">Logs</p>
              <p className="mt-2 text-sm text-ink/70">{fileLabel(item.logsPath)}</p>
            </SoftPanel>
            <SoftPanel className="p-4">
              <p className="text-sm font-semibold text-ink">Relatório</p>
              <p className="mt-2 text-sm text-ink/70">{fileLabel(item.reportPath)}</p>
            </SoftPanel>
            <SoftPanel className="p-4">
              <p className="text-sm font-semibold text-ink">PDFs capturados</p>
              <p className="mt-2 text-sm text-ink/70">{item.pdfsCaptured.length} arquivo(s)</p>
            </SoftPanel>
          </div>
        </Panel>
      </div>

      <Panel className="p-4 lg:p-5">
        <p className="ui-kicker">Andamento registrado</p>
        <div className="mt-3 space-y-3">
          {item.events.length ? (
            item.events.map((event: any) => (
              <SoftPanel key={event.id} className="p-4">
                <div className="flex flex-col gap-2 md:flex-row md:items-start md:justify-between">
                  <div>
                    <p className="text-sm font-semibold text-ink">{formatStatusLabel(event.type)}</p>
                    <p className="mt-1 text-sm leading-6 text-ink/70">{event.message}</p>
                  </div>
                  <span className="text-xs text-ink/60">{formatDateTime(event.createdAt)}</span>
                </div>
              </SoftPanel>
            ))
          ) : (
            <div className="ui-empty">Sem registros adicionais desta execução.</div>
          )}
        </div>
      </Panel>

      <div className="grid gap-4 xl:grid-cols-2">
        <Panel className="p-4 lg:p-5">
          <p className="ui-kicker">Detalhes técnicos</p>
          <div className="mt-3 space-y-3">
            <JsonDisclosure
              title="Ver dados técnicos da execução"
              value={{
                executionId: item.executionId,
                providerMessageId: item.providerMessageId,
                status: item.status,
                outcomeCategory: item.outcomeCategory,
                errorCode: item.errorCode ?? null,
                errorMessage: item.errorMessage ?? null
              }}
            />
            {item.rawPayloads.length ? (
              item.rawPayloads.map((payload: any, index: number) => (
                <JsonDisclosure
                  key={payload.id ?? `${payload.payloadType}-${index}`}
                  title={`Payload técnico ${index + 1}`}
                  value={payload}
                />
              ))
            ) : (
              <div className="ui-empty">Nenhum payload técnico registrado.</div>
            )}
          </div>
        </Panel>

        <Panel className="p-4 lg:p-5">
          <p className="ui-kicker">Evidências técnicas</p>
          <div className="mt-3 space-y-3">
            {item.evidences.length ? (
              item.evidences.map((evidence: any) => (
                <JsonDisclosure
                  key={evidence.id}
                  title={evidence.evidenceType}
                  value={evidence}
                />
              ))
            ) : (
              <div className="ui-empty">Nenhuma evidência técnica registrada.</div>
            )}
          </div>
        </Panel>
      </div>
    </section>
  );
}
