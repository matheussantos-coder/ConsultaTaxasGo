"use client";

import { FormEvent, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { apiBaseUrl } from "../lib/api";
import { useAuthStore } from "../stores/auth-store";

interface ClientDetailProps {
  id: string;
}

interface ClientDetailResponse {
  id: string;
  name: string;
  document: string;
  documentType: string;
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
    municipalRegistration: string;
    externalAccountRef: string | null;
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

export function ClientDetail({ id }: ClientDetailProps) {
  const token = useAuthStore((state) => state.token);
  const [contactEmail, setContactEmail] = useState("");
  const [contactName, setContactName] = useState("");
  const [contactRole, setContactRole] = useState("FINANCE");
  const [providerId, setProviderId] = useState("");
  const [municipalRegistration, setMunicipalRegistration] = useState("");
  const [externalAccountRef, setExternalAccountRef] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const query = useQuery({
    queryKey: ["client", id],
    queryFn: async () => {
      const response = await fetch(`${apiBaseUrl}/api/v1/clients/${id}`, {
        headers: {
          authorization: `Bearer ${token}`
        }
      });

      if (!response.ok) {
        throw new Error("Nao foi possivel carregar o cliente");
      }

      return response.json() as Promise<ClientDetailResponse>;
    },
    enabled: Boolean(token)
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
    enabled: Boolean(token)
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
        const payload = (await response.json()) as { message?: string };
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

  const handleAddContact = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    setStatusMessage(null);

    try {
      const response = await fetch(`${apiBaseUrl}/api/v1/clients/${id}/contacts`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`
        },
        body: JSON.stringify({
          email: contactEmail,
          name: contactName,
          role: contactRole,
          isPrimary: true,
          isBilling: contactRole === "FINANCE",
          isActive: true
        })
      });

      if (!response.ok) {
        const payload = (await response.json()) as { message?: string };
        throw new Error(payload.message ?? "Falha ao criar contato");
      }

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
      const response = await fetch(`${apiBaseUrl}/api/v1/clients/${id}/provider-accounts`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`
        },
        body: JSON.stringify({
          providerId,
          municipalRegistration,
          externalAccountRef
        })
      });

      if (!response.ok) {
        const payload = (await response.json()) as { message?: string };
        throw new Error(payload.message ?? "Falha ao criar vinculo municipal");
      }

      setProviderId("");
      setMunicipalRegistration("");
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

  return (
    <section className="space-y-6">
      <header className="space-y-2">
        <p className="text-sm uppercase tracking-[0.3em] text-moss">Cliente</p>
        <h2 className="text-3xl font-semibold">{query.data.name}</h2>
        <p className="text-sm text-ink/70">{query.data.documentType} {query.data.document}</p>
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
            value={providerId}
            onChange={(event) => setProviderId(event.target.value)}
            className="w-full rounded-2xl border border-ink/15 bg-shell px-4 py-3"
            placeholder="providerId do banco"
            required
          />
          <input
            value={municipalRegistration}
            onChange={(event) => setMunicipalRegistration(event.target.value)}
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
          {query.data.contacts.map((contact) => (
            <div key={contact.id} className="rounded-2xl border border-ink/10 p-4 text-sm">
              <p className="font-medium">{contact.email}</p>
              <p className="mt-1 text-ink/70">{contact.role} {contact.isPrimary ? "• principal" : ""}</p>
            </div>
          ))}
          {!query.data.contacts.length ? <p className="text-sm text-ink/60">Nenhum contato cadastrado.</p> : null}
        </div>
      </section>

      <section className="rounded-[2rem] border border-ink/10 bg-white p-6 shadow-sm">
        <p className="text-xs uppercase tracking-[0.3em] text-moss">Vinculos municipais</p>
        <div className="mt-4 space-y-3">
          {query.data.providerAccounts.map((account) => (
            <div key={account.id} className="rounded-2xl border border-ink/10 p-4 text-sm">
              <p className="font-medium">{account.providerName} ({account.providerCode})</p>
              <p className="mt-1 text-ink/70">Inscricao: {account.municipalRegistration}</p>
              <p className="mt-1 text-xs text-ink/50">ProviderId: {account.providerId}</p>
            </div>
          ))}
          {!query.data.providerAccounts.length ? (
            <p className="text-sm text-ink/60">Nenhum vinculo provider/documento cadastrado.</p>
          ) : null}
        </div>
      </section>

      <section className="rounded-[2rem] border border-ink/10 bg-white p-6 shadow-sm">
        <p className="text-xs uppercase tracking-[0.3em] text-moss">Historico de e-mails</p>
        <div className="mt-4 space-y-3">
          {historyQuery.data?.map((item) => {
            const dispatch = item.dispatch;
            const effectiveRecipients = Array.isArray(dispatch.metadata?.effectiveRecipients)
              ? (dispatch.metadata?.effectiveRecipients as string[])
              : dispatch.toEmails;
            const latestStatusEvent = [...item.events].reverse().find((event) => event.eventType === "STATUS_POLLED");
            const latestStatus =
              typeof latestStatusEvent?.payload?.providerStatus === "string"
                ? latestStatusEvent.payload.providerStatus
                : dispatch.status;

            return (
              <div key={dispatch.id} className="rounded-2xl border border-ink/10 p-4 text-sm">
                <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
                  <div className="space-y-1">
                    <p className="font-medium">{dispatch.subject}</p>
                    <p className="text-ink/70">{dispatch.status} • {dispatch.templateKey}</p>
                    <p className="text-xs text-ink/60">Destinatario: {effectiveRecipients.join(", ") || "n/a"}</p>
                    <p className="text-xs text-ink/60">From: {dispatch.fromEmail}</p>
                    <p className="text-xs text-ink/50">
                      Criado em {formatDate(dispatch.createdAt)}
                      {dispatch.acceptedAt ? ` • Aceito em ${formatDate(dispatch.acceptedAt)}` : ""}
                    </p>
                    <p className="text-xs text-ink/50">
                      ProviderMessageId: {dispatch.providerMessageId ?? "n/a"} • Ultimo status: {latestStatus}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => pollStatusMutation.mutate(dispatch.id)}
                    disabled={pollStatusMutation.isPending}
                    className="rounded-2xl border border-ink/15 px-4 py-2 text-xs font-medium text-ink disabled:opacity-60"
                  >
                    {pollStatusMutation.isPending ? "Consultando..." : "Consultar status"}
                  </button>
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
