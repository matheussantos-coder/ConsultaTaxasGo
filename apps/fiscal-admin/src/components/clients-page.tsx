"use client";

import Link from "next/link";
import { FormEvent, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiBaseUrl } from "../lib/api";
import { useAuthStore } from "../stores/auth-store";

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
    enabled: Boolean(token)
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
        <p className="text-sm uppercase tracking-[0.3em] text-moss">Clientes</p>
        <h2 className="text-3xl font-semibold">Cadastro operacional para dispatches</h2>
        <p className="max-w-3xl text-sm text-ink/70">
          Esta tela cria a base do Email Engine: cliente, documento e posterior vinculo municipal.
        </p>
      </header>

      <form onSubmit={handleSubmit} className="grid gap-4 rounded-[2rem] border border-ink/10 bg-white p-6 shadow-sm md:grid-cols-3">
        <input
          value={name}
          onChange={(event) => setName(event.target.value)}
          className="rounded-2xl border border-ink/15 bg-shell px-4 py-3"
          placeholder="Nome do cliente"
          required
        />
        <input
          value={document}
          onChange={(event) => setDocument(event.target.value)}
          className="rounded-2xl border border-ink/15 bg-shell px-4 py-3"
          placeholder="CPF ou CNPJ"
          required
        />
        <select
          value={documentType}
          onChange={(event) => setDocumentType(event.target.value)}
          className="rounded-2xl border border-ink/15 bg-shell px-4 py-3"
        >
          <option value="CNPJ">CNPJ</option>
          <option value="CPF">CPF</option>
        </select>
        {error ? <p className="text-sm text-red-700 md:col-span-3">{error}</p> : null}
        <button
          type="submit"
          disabled={submitting}
          className="rounded-2xl bg-ink px-5 py-3 text-sm font-medium text-white transition hover:bg-ember disabled:opacity-70 md:col-span-3"
        >
          {submitting ? "Salvando cliente..." : "Criar cliente"}
        </button>
      </form>

      <div className="space-y-4">
        {(query.data ?? []).map((client) => (
          <Link
            key={client.id}
            href={`/clientes/${client.id}`}
            className="block rounded-[2rem] border border-ink/10 bg-white p-6 shadow-sm transition hover:border-ember/40"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-lg font-semibold">{client.name}</p>
                <p className="text-sm text-ink/70">{client.documentType} {maskDocument(client.document)}</p>
              </div>
              <span className="rounded-full bg-shell px-3 py-1 text-xs text-ink/60">{client.status}</span>
            </div>
            <div className="mt-4 grid gap-2 text-sm text-ink/70 md:grid-cols-3">
              <p>Contato principal: {client.contacts.find((contact) => contact.isPrimary)?.email ?? "-"}</p>
              <p>Vinculos municipais: {client.providerAccounts.length}</p>
              <p>Dispatches: {client.emailDispatches.length}</p>
            </div>
          </Link>
        ))}
        {!query.isLoading && !query.data?.length ? (
          <div className="rounded-[2rem] border border-dashed border-ink/15 bg-white/60 p-6 text-sm text-ink/60">
            Nenhum cliente cadastrado ainda.
          </div>
        ) : null}
      </div>
    </section>
  );
}

function maskDocument(value: string) {
  const digits = value.replace(/\D/g, "");
  if (digits.length <= 4) {
    return "****";
  }

  return `${digits.slice(0, 2)}***${digits.slice(-2)}`;
}
