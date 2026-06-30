"use client";

import Link from "next/link";
import { FormEvent, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiBaseUrl } from "../lib/api";
import { isUsableAdminToken, useAuthStore } from "../stores/auth-store";

interface ClientListItem {
  id: string;
  name: string;
  document: string;
  documentType: string;
  status: string;
  contacts: Array<{ id: string; email: string; isPrimary: boolean }>;
  providerAccounts: Array<{ id: string; municipalRegistration: string; providerCode: string }>;
  emailDispatches: Array<{ id: string; status: string; templateKey: string; createdAt: string }>;
}

export function ClientsPage() {
  const token = useAuthStore((state) => state.token);
  const hydrated = useAuthStore((state) => state.hydrated);
  const [name, setName] = useState("");
  const [document, setDocument] = useState("");
  const [documentType, setDocumentType] = useState("CNPJ");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const query = useQuery({
    queryKey: ["clients"],
    queryFn: async () => {
      const response = await fetch(`${apiBaseUrl}/api/v1/clients`, {
        headers: {
          authorization: `Bearer ${token}`
        }
      });

      if (!response.ok) {
        throw new Error("Nao foi possivel carregar os clientes");
      }

      return response.json() as Promise<ClientListItem[]>;
    },
    enabled: hydrated && isUsableAdminToken(token)
  });

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitting(true);
    setError(null);

    try {
      const response = await fetch(`${apiBaseUrl}/api/v1/clients`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`
        },
        body: JSON.stringify({
          name,
          document,
          documentType
        })
      });

      if (!response.ok) {
        const payload = (await response.json()) as { message?: string };
        throw new Error(payload.message ?? "Falha ao criar cliente");
      }

      setName("");
      setDocument("");
      await query.refetch();
    } catch (submissionError) {
      setError(submissionError instanceof Error ? submissionError.message : "Falha ao criar cliente");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section className="space-y-6">
      <header className="space-y-2">
        <p className="ui-kicker">Clientes</p>
        <h2 className="text-3xl font-semibold tracking-[-0.04em]">Cadastro operacional para dispatches</h2>
        <p className="max-w-3xl text-sm text-ink/70">
          Esta tela cria a base do Email Engine: cliente, documento e posterior vinculo municipal.
        </p>
      </header>

      <form onSubmit={handleSubmit} className="ui-panel grid gap-4 p-6 md:grid-cols-3">
        <input
          value={name}
          onChange={(event) => setName(event.target.value)}
          className="ui-input"
          placeholder="Nome do cliente"
          required
        />
        <input
          value={document}
          onChange={(event) => setDocument(event.target.value)}
          className="ui-input"
          placeholder="CPF ou CNPJ"
          required
        />
        <select
          value={documentType}
          onChange={(event) => setDocumentType(event.target.value)}
          className="ui-input"
        >
          <option value="CNPJ">CNPJ</option>
          <option value="CPF">CPF</option>
        </select>
        {error ? <p className="text-sm text-red-700 md:col-span-3">{error}</p> : null}
        <button
          type="submit"
          disabled={submitting}
          className="ui-button-primary disabled:opacity-70 md:col-span-3"
        >
          {submitting ? "Salvando cliente..." : "Criar cliente"}
        </button>
      </form>

      <div className="space-y-4">
        {(query.data ?? []).map((client) => (
          <Link
            key={client.id}
            href={`/clientes/${client.id}`}
            className="ui-panel block p-6 transition hover:border-ember/40"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-lg font-semibold">{client.name}</p>
                <p className="text-sm text-ink/70">{client.documentType} {client.document}</p>
              </div>
              <span className="ui-badge">{client.status}</span>
            </div>
            <div className="mt-4 grid gap-2 text-sm text-ink/70 md:grid-cols-3">
              <p>Contato principal: {client.contacts.find((contact) => contact.isPrimary)?.email ?? "-"}</p>
              <p>Vinculos municipais: {client.providerAccounts.length}</p>
              <p>Dispatches: {client.emailDispatches.length}</p>
            </div>
          </Link>
        ))}
        {!query.isLoading && !query.data?.length ? (
          <div className="ui-empty">
            Nenhum cliente cadastrado ainda.
          </div>
        ) : null}
      </div>
    </section>
  );
}
