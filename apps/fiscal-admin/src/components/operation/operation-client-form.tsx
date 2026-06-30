"use client";

import { FormEvent, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { isUsableAdminToken, useAuthStore } from "../../stores/auth-store";
import { Button } from "../ui/button";
import { PageHeader } from "../ui/page-header";
import { Panel, SoftPanel } from "../ui/panel";
import { operationFetch } from "./operation-api";
import { formatProviderLabel } from "./operation-format";

export function OperationClientForm() {
  const token = useAuthStore((state) => state.token);
  const hydrated = useAuthStore((state) => state.hydrated);
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({
    name: "",
    document: "",
    documentType: "CNPJ",
    email: "",
    phone: "",
    source: "manual",
    importSource: "",
    active: true,
    isTest: false,
    processingBlocked: false,
    processingBlockedReason: "",
    receivesTaxEmails: true,
    contacts: [
      { name: "", email: "", role: "FINANCE", isActive: true, receivesTaxEmails: true, isPrimary: true }
    ],
    providerAccounts: [] as Array<{ providerCode: string; providerIdentifier: string; identifierType: string; active: boolean; }>
  });

  const providersQuery = useQuery({
    queryKey: ["operation-providers"],
    queryFn: () => operationFetch<any[]>(token, "/providers"),
    enabled: hydrated && isUsableAdminToken(token)
  });

  const createMutation = useMutation({
    mutationFn: () =>
      operationFetch<any>(token, "/clients", {
        method: "POST",
        body: JSON.stringify(form)
      }),
    onSuccess: (data) => {
      router.push(`/operacao/clientes?created=${data.id}`);
    },
    onError: (mutationError) => {
      setError(mutationError instanceof Error ? mutationError.message : "Falha ao criar o cliente");
    }
  });

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    createMutation.mutate();
  };

  const toggleProvider = (providerCode: string, identifierType: string) => {
    const exists = form.providerAccounts.find((item) => item.providerCode === providerCode);
    if (exists) {
      setForm((current) => ({
        ...current,
        providerAccounts: current.providerAccounts.filter((item) => item.providerCode !== providerCode)
      }));
      return;
    }

    setForm((current) => ({
      ...current,
      providerAccounts: [
        ...current.providerAccounts,
        { providerCode, providerIdentifier: "", identifierType, active: true }
      ]
    }));
  };

  return (
    <section className="space-y-4">
      <PageHeader
        eyebrow="Operacao"
        title="Novo cliente"
        description="Cadastro manual estruturado por secoes para reduzir erro operacional e acelerar a configuracao inicial."
      />

      <form onSubmit={handleSubmit} className="space-y-4">
        <Panel className="p-4">
          <div className="mb-4">
            <p className="ui-kicker">Dados do cliente</p>
            <h2 className="mt-1 text-base font-semibold text-ink">Identificacao principal</h2>
          </div>
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
            <label>
              <span className="ui-label">Nome do cliente</span>
              <input value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} className="ui-input" placeholder="Razao social" required />
            </label>
            <label>
              <span className="ui-label">Documento</span>
              <input value={form.document} onChange={(event) => setForm({ ...form, document: event.target.value })} className="ui-input" placeholder="CPF ou CNPJ" required />
            </label>
            <label>
              <span className="ui-label">Tipo de documento</span>
              <select value={form.documentType} onChange={(event) => setForm({ ...form, documentType: event.target.value })} className="ui-input">
                <option value="CNPJ">CNPJ</option>
                <option value="CPF">CPF</option>
              </select>
            </label>
            <label>
              <span className="ui-label">Status inicial</span>
              <select
                value={form.active ? "active" : "inactive"}
                onChange={(event) => setForm({ ...form, active: event.target.value === "active" })}
                className="ui-input"
              >
                <option value="active">Ativo</option>
                <option value="inactive">Inativo</option>
              </select>
            </label>
            <label>
              <span className="ui-label">Origem</span>
              <select value={form.source} onChange={(event) => setForm({ ...form, source: event.target.value })} className="ui-input">
                <option value="manual">Manual</option>
                <option value="spreadsheet_import">Planilha</option>
                <option value="api_test">API/Teste</option>
              </select>
            </label>
          </div>
        </Panel>

        <Panel className="p-4">
          <div className="mb-4">
            <p className="ui-kicker">Contato financeiro</p>
            <h2 className="mt-1 text-base font-semibold text-ink">Canal principal de envio</h2>
          </div>
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
            <label>
              <span className="ui-label">E-mail principal</span>
              <input value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} className="ui-input" placeholder="financeiro@empresa.com" required />
            </label>
            <label>
              <span className="ui-label">Telefone</span>
              <input value={form.phone} onChange={(event) => setForm({ ...form, phone: event.target.value })} className="ui-input" placeholder="(62) 99999-9999" />
            </label>
            <label>
              <span className="ui-label">Receber e-mails de taxas</span>
              <select
                value={form.receivesTaxEmails ? "yes" : "no"}
                onChange={(event) => setForm({ ...form, receivesTaxEmails: event.target.value === "yes" })}
                className="ui-input"
              >
                <option value="yes">Sim</option>
                <option value="no">Nao</option>
              </select>
            </label>
          </div>

          <div className="mt-4 space-y-3">
            {form.contacts.map((contact, index) => (
              <SoftPanel key={index} className="p-4">
                <div className="grid gap-3 xl:grid-cols-5">
                  <label>
                    <span className="ui-label">Nome do contato</span>
                    <input
                      value={contact.name}
                      onChange={(event) =>
                        setForm((current) => ({
                          ...current,
                          contacts: current.contacts.map((item, itemIndex) =>
                            itemIndex === index ? { ...item, name: event.target.value } : item
                          )
                        }))
                      }
                      className="ui-input"
                      placeholder="Responsavel"
                    />
                  </label>
                  <label>
                    <span className="ui-label">E-mail do contato</span>
                    <input
                      value={contact.email}
                      onChange={(event) =>
                        setForm((current) => ({
                          ...current,
                          contacts: current.contacts.map((item, itemIndex) =>
                            itemIndex === index ? { ...item, email: event.target.value } : item
                          )
                        }))
                      }
                      className="ui-input"
                      placeholder="contato@empresa.com"
                      required
                    />
                  </label>
                  <label>
                    <span className="ui-label">Perfil</span>
                    <select
                      value={contact.role}
                      onChange={(event) =>
                        setForm((current) => ({
                          ...current,
                          contacts: current.contacts.map((item, itemIndex) =>
                            itemIndex === index ? { ...item, role: event.target.value } : item
                          )
                        }))
                      }
                      className="ui-input"
                    >
                      <option value="FINANCE">Financeiro</option>
                      <option value="ADMIN">Administrativo</option>
                      <option value="OWNER">Responsavel</option>
                      <option value="OTHER">Outro</option>
                    </select>
                  </label>
                  <label>
                    <span className="ui-label">Contato ativo</span>
                    <select
                      value={contact.isActive ? "yes" : "no"}
                      onChange={(event) =>
                        setForm((current) => ({
                          ...current,
                          contacts: current.contacts.map((item, itemIndex) =>
                            itemIndex === index ? { ...item, isActive: event.target.value === "yes" } : item
                          )
                        }))
                      }
                      className="ui-input"
                    >
                      <option value="yes">Sim</option>
                      <option value="no">Nao</option>
                    </select>
                  </label>
                  <label>
                    <span className="ui-label">Recebe taxas</span>
                    <select
                      value={contact.receivesTaxEmails ? "yes" : "no"}
                      onChange={(event) =>
                        setForm((current) => ({
                          ...current,
                          contacts: current.contacts.map((item, itemIndex) =>
                            itemIndex === index ? { ...item, receivesTaxEmails: event.target.value === "yes" } : item
                          )
                        }))
                      }
                      className="ui-input"
                    >
                      <option value="yes">Sim</option>
                      <option value="no">Nao</option>
                    </select>
                  </label>
                </div>
              </SoftPanel>
            ))}
          </div>

          <div className="mt-3">
            <Button
              variant="secondary"
              onClick={() =>
                setForm((current) => ({
                  ...current,
                  contacts: [
                    ...current.contacts,
                    { name: "", email: "", role: "OTHER", isActive: true, receivesTaxEmails: false, isPrimary: false }
                  ]
                }))
              }
            >
              Adicionar contato
            </Button>
          </div>
        </Panel>

        <Panel className="p-4">
          <div className="mb-4">
            <p className="ui-kicker">Providers para consulta</p>
            <h2 className="mt-1 text-base font-semibold text-ink">Prefeituras vinculadas</h2>
          </div>
          <div className="grid gap-3 xl:grid-cols-2">
            {(providersQuery.data ?? []).map((provider) => {
              const selected = form.providerAccounts.find((item) => item.providerCode === provider.code);
              return (
                <SoftPanel key={provider.code} className="p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="text-sm font-semibold text-ink">{formatProviderLabel(provider.code)}</p>
                      <p className="mt-1 text-xs leading-5 text-ink/60">
                        {provider.code === "aparecida"
                          ? "Aparecida usa CNPJ/CPF do contribuinte."
                          : "Goiania usa inscricao municipal."}
                      </p>
                    </div>
                    <input type="checkbox" checked={Boolean(selected)} onChange={() => toggleProvider(provider.code, provider.identifierType)} />
                  </div>
                  {selected ? (
                    <div className="mt-4">
                      <label>
                        <span className="ui-label">{provider.identifierLabel}</span>
                        <input
                          value={selected.providerIdentifier}
                          onChange={(event) =>
                            setForm((current) => ({
                              ...current,
                              providerAccounts: current.providerAccounts.map((item) =>
                                item.providerCode === provider.code
                                  ? { ...item, providerIdentifier: event.target.value }
                                  : item
                              )
                            }))
                          }
                          className="ui-input"
                          placeholder={provider.identifierLabel}
                          required
                        />
                      </label>
                    </div>
                  ) : null}
                </SoftPanel>
              );
            })}
          </div>
        </Panel>

        <Panel className="p-4">
          <div className="mb-4">
            <p className="ui-kicker">Configuracoes de envio</p>
            <h2 className="mt-1 text-base font-semibold text-ink">Regras iniciais</h2>
          </div>
          <div className="grid gap-3 md:grid-cols-2">
            <SoftPanel className="p-4">
              <p className="text-sm font-medium text-ink">Envio de taxas</p>
              <p className="mt-2 text-sm leading-6 text-ink/70">
                {form.receivesTaxEmails ? "Cliente habilitado para receber guias automaticamente." : "Envio automatico desativado."}
              </p>
            </SoftPanel>
            <SoftPanel className="p-4">
              <p className="text-sm font-medium text-ink">Status cadastral</p>
              <p className="mt-2 text-sm leading-6 text-ink/70">
                {form.active ? "Cliente sera salvo como ativo e pode entrar no lote diario." : "Cliente sera salvo como inativo."}
              </p>
            </SoftPanel>
          </div>
          <div className="mt-3 grid gap-3 md:grid-cols-2 xl:grid-cols-4">
            <label>
              <span className="ui-label">Conta de teste/API</span>
              <select value={form.isTest ? "yes" : "no"} onChange={(event) => setForm({ ...form, isTest: event.target.value === "yes" })} className="ui-input">
                <option value="no">Nao</option>
                <option value="yes">Sim</option>
              </select>
            </label>
            <label>
              <span className="ui-label">Bloqueio operacional</span>
              <select value={form.processingBlocked ? "yes" : "no"} onChange={(event) => setForm({ ...form, processingBlocked: event.target.value === "yes" })} className="ui-input">
                <option value="no">Nao</option>
                <option value="yes">Sim</option>
              </select>
            </label>
            <label className="md:col-span-2">
              <span className="ui-label">Origem de importacao</span>
              <input value={form.importSource} onChange={(event) => setForm({ ...form, importSource: event.target.value })} className="ui-input" placeholder="tools/import-contacts ou integracao externa" />
            </label>
            <label className="md:col-span-2 xl:col-span-4">
              <span className="ui-label">Motivo do bloqueio</span>
              <input value={form.processingBlockedReason} onChange={(event) => setForm({ ...form, processingBlockedReason: event.target.value })} className="ui-input" placeholder="Preencha quando o bloqueio operacional estiver ativo" />
            </label>
          </div>
        </Panel>

        {error ? <p className="text-sm text-red-700">{error}</p> : null}

        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={createMutation.isPending}>
            {createMutation.isPending ? "Salvando..." : "Salvar cliente"}
          </Button>
          <Button variant="secondary" onClick={() => router.push("/operacao/clientes")}>
            Cancelar
          </Button>
        </div>
      </form>
    </section>
  );
}
