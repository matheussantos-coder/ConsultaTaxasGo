"use client";

import { FormEvent, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { apiBaseUrl } from "../lib/api";
import { isUsableAdminToken, useAuthStore } from "../stores/auth-store";
import { operationFetch } from "./operation/operation-api";
import {
  describeProviderDelivery,
  maskDocument,
  maskEmail
} from "./operation/operation-format";
import { Badge } from "./ui/badge";

interface ClientDetailProps {
  id: string;
  variant?: "default" | "operation";
}

interface ClientDetailResponse {
  id: string;
  name: string;
  document: string;
  documentType: string;
  status: string;
  source: string | null;
  importSource: string | null;
  isTest: boolean;
  processingBlocked: boolean;
  processingBlockedReason: string | null;
  metadata: {
    phone: string | null;
    receivesTaxEmails: boolean;
    primaryEmail: string | null;
  } | null;
  contacts: Array<{
    id: string;
    email: string;
    name: string | null;
    role: string;
    isPrimary: boolean;
    isActive: boolean;
  }>;
  providerAccounts: Array<{
    id: string;
    providerId: string;
    providerCode: string;
    providerName: string;
    providerIdentifier: string;
    identifierType: string;
    status: string;
  }>;
}

interface EmailDispatchHistoryItem {
  dispatch: {
    id: string;
    status: string;
    templateKey: string;
    subject: string;
    fromEmail: string;
    toEmails: string[];
    providerMessageId: string | null;
    acceptedAt: string | null;
    createdAt: string;
    metadata: Record<string, unknown> | null;
  };
  events: Array<{
    eventType: string;
    payload: Record<string, unknown> | null;
    eventAt: string;
  }>;
}

interface ManualConfirmationPayload {
  inboxConfirmed: true;
  attachmentInboxConfirmed: true;
  pdfOpened: true;
  pdfCorrect: true;
  confirmedBy: "manual_user_confirmation";
  notes: string;
}

export function ClientDetail({ id, variant = "default" }: ClientDetailProps) {
  const token = useAuthStore((state) => state.token);
  const hydrated = useAuthStore((state) => state.hydrated);
  const [contactEmail, setContactEmail] = useState("");
  const [contactName, setContactName] = useState("");
  const [contactRole, setContactRole] = useState("FINANCE");
  const [providerCode, setProviderCode] = useState("");
  const [providerIdentifier, setProviderIdentifier] = useState("");
  const [externalAccountRef, setExternalAccountRef] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [confirmingDispatchId, setConfirmingDispatchId] = useState<string | null>(null);

  const query = useQuery({
    queryKey: ["client", id],
    queryFn: () => operationFetch<ClientDetailResponse>(token, `/clients/${id}`),
    enabled: hydrated && isUsableAdminToken(token)
  });

  const historyQuery = useQuery({
    queryKey: ["client-email-history", id],
    queryFn: async () => {
      const response = await fetch(`${apiBaseUrl}/api/v1/email-dispatches?clientId=${encodeURIComponent(id)}`, {
        headers: {
          authorization: `Bearer ${token}`
        }
      });

      if (!response.ok) {
        throw new Error("Nao foi possivel carregar o historico de e-mails");
      }

      return response.json() as Promise<EmailDispatchHistoryItem[]>;
    },
    enabled: hydrated && isUsableAdminToken(token)
  });

  const pollStatusMutation = useMutation({
    mutationFn: async (dispatchId: string) => {
      const response = await fetch(`${apiBaseUrl}/api/v1/email-dispatches/${dispatchId}/poll-status`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`
        },
        body: JSON.stringify({})
      });

      if (!response.ok) {
        const payload = (await response.json().catch(() => ({ message: "Falha ao consultar status" }))) as {
          message?: string;
        };
        throw new Error(payload.message ?? "Falha ao consultar status");
      }

      return response.json();
    },
    onSuccess: async () => {
      setStatusMessage("Status consultado com sucesso.");
      await historyQuery.refetch();
    },
    onError: (mutationError) => {
      setStatusMessage(mutationError instanceof Error ? mutationError.message : "Falha ao consultar status.");
    }
  });

  const manualConfirmationMutation = useMutation({
    mutationFn: async ({ dispatchId, payload }: { dispatchId: string; payload: ManualConfirmationPayload }) => {
      const response = await fetch(`${apiBaseUrl}/api/v1/email-dispatches/${dispatchId}/manual-confirmation`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`
        },
        body: JSON.stringify(payload)
      });

      if (!response.ok) {
        const result = (await response.json().catch(() => ({ message: "Falha ao confirmar inbox" }))) as {
          message?: string;
        };
        throw new Error(result.message ?? "Falha ao confirmar inbox");
      }

      return response.json();
    },
    onSuccess: async () => {
      setStatusMessage("Confirmacao manual registrada.");
      setConfirmingDispatchId(null);
      await historyQuery.refetch();
    },
    onError: (mutationError) => {
      setStatusMessage(mutationError instanceof Error ? mutationError.message : "Falha ao confirmar inbox.");
    }
  });

  const handleAddContact = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    setStatusMessage(null);

    try {
      await operationFetch(token, `/clients/${id}/contacts`, {
        method: "POST",
        body: JSON.stringify({
          email: contactEmail,
          name: contactName,
          role: contactRole,
          isPrimary: true,
          receivesTaxEmails: contactRole === "FINANCE",
          isActive: true
        })
      });

      setContactEmail("");
      setContactName("");
      await query.refetch();
    } catch (submissionError) {
      setError(submissionError instanceof Error ? submissionError.message : "Falha ao criar contato");
    }
  };

  const handleAddProviderAccount = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    setStatusMessage(null);

    try {
      await operationFetch(token, `/clients/${id}/provider-accounts`, {
        method: "POST",
        body: JSON.stringify({
          providerCode,
          providerIdentifier,
          identifierType: "inscricao_municipal",
          metadata: externalAccountRef ? { externalAccountRef } : undefined
        })
      });

      setProviderCode("");
      setProviderIdentifier("");
      setExternalAccountRef("");
      await query.refetch();
    } catch (submissionError) {
      setError(submissionError instanceof Error ? submissionError.message : "Falha ao criar vinculo municipal");
    }
  };

  if (query.isLoading) {
    return <p className="text-sm text-ink/70">Carregando cliente...</p>;
  }

  if (query.error || !query.data) {
    return <p className="text-sm text-red-700">Falha ao carregar cliente.</p>;
  }

  const client = query.data;
  const headingLabel = variant === "operation" ? "Operacao" : "Cliente";

  return (
    <section className="space-y-6">
      <header className="space-y-2">
        <p className="text-sm uppercase tracking-[0.3em] text-moss">{headingLabel}</p>
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-3xl font-semibold">{client.name}</h2>
          {client.isTest ? <Badge tone="warning">Teste/API</Badge> : null}
          {client.processingBlocked ? <Badge tone="danger">Bloqueado</Badge> : null}
          {(client.isTest || client.processingBlocked) ? <Badge tone="muted">Fora do processamento</Badge> : null}
        </div>
        <p className="text-sm text-ink/70">
          {client.documentType} {maskDocument(client.document, client.documentType)}
        </p>
        <div className="space-y-1 text-sm text-ink/70">
          <p>E-mail principal: {maskEmail(client.metadata?.primaryEmail)}</p>
          <p>Source: {client.source ?? "-"}</p>
          <p>Importacao: {client.importSource ?? "-"}</p>
          {client.processingBlocked ? (
            <>
              <p className="font-medium text-red-700">Cliente bloqueado para processamento</p>
              <p className="text-red-700">Motivo: {client.processingBlockedReason ?? "Nao informado"}</p>
            </>
          ) : null}
        </div>
      </header>

      {error ? <p className="text-sm text-red-700">{error}</p> : null}
      {statusMessage ? <p className="text-sm text-ink/70">{statusMessage}</p> : null}

      <div className="grid gap-6 xl:grid-cols-2">
        <form onSubmit={handleAddContact} className="space-y-3 rounded-[2rem] border border-ink/10 bg-white p-6 shadow-sm">
          <p className="text-xs uppercase tracking-[0.3em] text-moss">Contato principal</p>
          <input
            value={contactEmail}
            onChange={(event) => setContactEmail(event.target.value)}
            className="w-full rounded-2xl border border-ink/15 bg-shell px-4 py-3"
            placeholder="financeiro@cliente.com"
            required
          />
          <input
            value={contactName}
            onChange={(event) => setContactName(event.target.value)}
            className="w-full rounded-2xl border border-ink/15 bg-shell px-4 py-3"
            placeholder="Nome do contato"
          />
          <select
            value={contactRole}
            onChange={(event) => setContactRole(event.target.value)}
            className="w-full rounded-2xl border border-ink/15 bg-shell px-4 py-3"
          >
            <option value="FINANCE">FINANCE</option>
            <option value="ADMIN">ADMIN</option>
            <option value="OWNER">OWNER</option>
            <option value="OTHER">OTHER</option>
          </select>
          <button type="submit" className="rounded-2xl bg-ink px-5 py-3 text-sm font-medium text-white">
            Salvar contato
          </button>
        </form>

        <form onSubmit={handleAddProviderAccount} className="space-y-3 rounded-[2rem] border border-ink/10 bg-white p-6 shadow-sm">
          <p className="text-xs uppercase tracking-[0.3em] text-moss">Vinculo provider/documento</p>
          <input
            value={providerCode}
            onChange={(event) => setProviderCode(event.target.value)}
            className="w-full rounded-2xl border border-ink/15 bg-shell px-4 py-3"
            placeholder="goiania"
            required
          />
          <input
            value={providerIdentifier}
            onChange={(event) => setProviderIdentifier(event.target.value)}
            className="w-full rounded-2xl border border-ink/15 bg-shell px-4 py-3"
            placeholder="Inscricao municipal"
            required
          />
          <input
            value={externalAccountRef}
            onChange={(event) => setExternalAccountRef(event.target.value)}
            className="w-full rounded-2xl border border-ink/15 bg-shell px-4 py-3"
            placeholder="Referencia externa opcional"
          />
          <button type="submit" className="rounded-2xl bg-ink px-5 py-3 text-sm font-medium text-white">
            Salvar vinculo
          </button>
        </form>
      </div>

      <section className="rounded-[2rem] border border-ink/10 bg-white p-6 shadow-sm">
        <p className="text-xs uppercase tracking-[0.3em] text-moss">Contatos</p>
        <div className="mt-4 space-y-3">
          {client.contacts.map((contact) => (
            <div key={contact.id} className="rounded-2xl border border-ink/10 p-4 text-sm">
              <p className="font-medium">{maskEmail(contact.email)}</p>
              <p className="mt-1 text-ink/70">{contact.role} {contact.isPrimary ? "- principal" : ""}</p>
            </div>
          ))}
          {!client.contacts.length ? <p className="text-sm text-ink/60">Nenhum contato cadastrado.</p> : null}
        </div>
      </section>

      <section className="rounded-[2rem] border border-ink/10 bg-white p-6 shadow-sm">
        <p className="text-xs uppercase tracking-[0.3em] text-moss">Vinculos municipais</p>
        <div className="mt-4 space-y-3">
          {client.providerAccounts.map((account) => (
            <div key={account.id} className="rounded-2xl border border-ink/10 p-4 text-sm">
              <p className="font-medium">{account.providerName} ({account.providerCode})</p>
              <p className="mt-1 text-ink/70">Identificador: {maskDocument(account.providerIdentifier)}</p>
              <p className="mt-1 text-xs text-ink/50">Tipo: {account.identifierType}</p>
            </div>
          ))}
          {!client.providerAccounts.length ? (
            <p className="text-sm text-ink/60">Nenhum vinculo provider/documento cadastrado.</p>
          ) : null}
        </div>
      </section>

      <section className="rounded-[2rem] border border-ink/10 bg-white p-6 shadow-sm">
        <p className="text-xs uppercase tracking-[0.3em] text-moss">Historico de e-mails</p>
        <div className="mt-4 space-y-3">
          {historyQuery.data?.map((item) => {
            const dispatch = item.dispatch;
            const metadata = dispatch.metadata ?? {};
            const effectiveRecipients = Array.isArray(metadata.recipientEffective)
              ? (metadata.recipientEffective as string[])
              : Array.isArray(metadata.effectiveRecipients)
                ? (metadata.effectiveRecipients as string[])
                : dispatch.toEmails;
            const latestStatusEvent = [...item.events].reverse().find((event) => event.eventType === "STATUS_POLLED");
            const latestStatus =
              typeof latestStatusEvent?.payload?.providerStatus === "string"
                ? latestStatusEvent.payload.providerStatus
                : dispatch.status;
            const providerDelivery = describeProviderDelivery(metadata, dispatch.status);
            const inboxConfirmed = metadata.inboxConfirmed === true;
            const attachmentInboxConfirmed = metadata.attachmentInboxConfirmed === true;
            const pdfOpened = metadata.pdfOpened === true;
            const pdfCorrect = metadata.pdfCorrect === true;
            const manualConfirmedAt = typeof metadata.inboxConfirmedAt === "string" ? metadata.inboxConfirmedAt : null;
            const canConfirm = !inboxConfirmed && Array.isArray(metadata.recipientEffective) && metadata.recipientEffective.length > 0;

            return (
              <div key={dispatch.id} className="rounded-2xl border border-ink/10 p-4 text-sm">
                <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
                  <div className="space-y-1">
                    <p className="font-medium">{dispatch.subject}</p>
                    <p className="text-ink/70">{dispatch.status} - {dispatch.templateKey}</p>
                    <p className="text-xs text-ink/60">Destinatario: {maskEmail(effectiveRecipients)}</p>
                    <p className="text-xs text-ink/60">From: {maskEmail(dispatch.fromEmail)}</p>
                    <p className="text-xs text-ink/50">
                      Criado em {formatDate(dispatch.createdAt)}
                      {dispatch.acceptedAt ? ` - Aceito em ${formatDate(dispatch.acceptedAt)}` : ""}
                    </p>
                    <p className="text-xs text-ink/50">
                      ProviderMessageId: {dispatch.providerMessageId ?? "n/a"} - Ultimo status: {latestStatus}
                    </p>
                    <p className="text-xs text-ink/60">Leitura operacional: {providerDelivery.label}</p>
                    <p className="text-xs text-ink/60">{providerDelivery.detail}</p>
                    <p className="text-xs text-ink/50">
                      Validado para operacao: {providerDelivery.operationalReady ? "sim" : "nao"}
                    </p>
                    <div className="flex flex-wrap gap-2 pt-1">
                      {inboxConfirmed ? <Badge tone="success">Inbox confirmado</Badge> : null}
                      {attachmentInboxConfirmed ? <Badge tone="success">Anexo confirmado</Badge> : null}
                      {pdfOpened ? <Badge tone="success">PDF aberto</Badge> : null}
                      {pdfCorrect ? <Badge tone="success">PDF correto</Badge> : null}
                    </div>
                    {manualConfirmedAt ? (
                      <p className="text-xs text-ink/50">Confirmado manualmente em {formatDate(manualConfirmedAt)}</p>
                    ) : null}
                  </div>
                  <div className="flex flex-col gap-2">
                    <button
                      type="button"
                      onClick={() => pollStatusMutation.mutate(dispatch.id)}
                      disabled={pollStatusMutation.isPending}
                      className="rounded-2xl border border-ink/15 px-4 py-2 text-xs font-medium text-ink disabled:opacity-60"
                    >
                      {pollStatusMutation.isPending ? "Consultando..." : "Consultar status"}
                    </button>
                    <button
                      type="button"
                      disabled={!canConfirm || manualConfirmationMutation.isPending}
                      onClick={async () => {
                        const confirmed = window.confirm(
                          "Confirme apenas se voce abriu o inbox, viu o e-mail, abriu o PDF e validou que a guia esta correta."
                        );
                        if (!confirmed) {
                          return;
                        }

                        setConfirmingDispatchId(dispatch.id);
                        await manualConfirmationMutation.mutateAsync({
                          dispatchId: dispatch.id,
                          payload: {
                            inboxConfirmed: true,
                            attachmentInboxConfirmed: true,
                            pdfOpened: true,
                            pdfCorrect: true,
                            confirmedBy: "manual_user_confirmation",
                            notes: "E-mail recebido no inbox de teste com PDF anexo aberto e correto."
                          }
                        });
                      }}
                      className="rounded-2xl border border-emerald-300 px-4 py-2 text-xs font-medium text-emerald-700 disabled:opacity-60"
                    >
                      {manualConfirmationMutation.isPending && confirmingDispatchId === dispatch.id
                        ? "Confirmando..."
                        : "Confirmar recebimento no inbox"}
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
          {!historyQuery.data?.length ? (
            <p className="text-sm text-ink/60">Nenhum dispatch criado ainda. O historico de e-mails aparecera aqui assim que houver envios ou dry-runs.</p>
          ) : null}
        </div>
      </section>
    </section>
  );
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat("pt-BR", {
    dateStyle: "short",
    timeStyle: "short"
  }).format(new Date(value));
}
