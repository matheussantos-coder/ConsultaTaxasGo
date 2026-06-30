"use client";

import { FormEvent, useEffect, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { isUsableAdminToken, useAuthStore } from "../../stores/auth-store";
import { Button } from "../ui/button";
import { Badge } from "../ui/badge";
import { PageHeader } from "../ui/page-header";
import { Panel, SoftPanel } from "../ui/panel";
import { operationFetch } from "./operation-api";

type EmailTemplateResponse = {
  id: string;
  key: string;
  name: string;
  subject: string;
  greeting: string | null;
  body: string;
  signature: string | null;
  isActive: boolean;
  updatedAt: string;
  templateMode?: string;
  customTemplateEnabled?: boolean;
  supportedVariables: Array<{
    key: string;
    aliases: string[];
    placeholder: string;
    description: string;
  }>;
};

export function OperationEmailPage() {
  const token = useAuthStore((state) => state.token);
  const hydrated = useAuthStore((state) => state.hydrated);
  const [message, setMessage] = useState<string | null>(null);
  const [form, setForm] = useState({
    name: "",
    subject: "",
    greeting: "",
    body: "",
    signature: ""
  });

  const templateQuery = useQuery({
    queryKey: ["operation-email-template"],
    queryFn: () => operationFetch<EmailTemplateResponse>(token, "/email/template"),
    enabled: hydrated && isUsableAdminToken(token)
  });

  useEffect(() => {
    if (!templateQuery.data) {
      return;
    }
    setForm({
      name: templateQuery.data.name,
      subject: templateQuery.data.subject,
      greeting: templateQuery.data.greeting ?? "",
      body: templateQuery.data.body,
      signature: templateQuery.data.signature ?? ""
    });
  }, [templateQuery.data]);

  const previewMutation = useMutation({
    mutationFn: () =>
      operationFetch<any>(token, "/email/template/preview", {
        method: "POST",
        body: JSON.stringify({
          ...form,
          variables: {
            cidade: "Aparecida de Goiânia",
            cliente: "Cliente Exemplo",
            razaoSocial: "Cliente Exemplo LTDA",
            inscricaoMunicipal: "7654321",
            valorTotal: "R$ 1.520,32",
            dataEnvio: "15/06/2026 10:30",
            quantidadeGuias: "3"
          }
        })
      })
  });

  const saveMutation = useMutation({
    mutationFn: () =>
      operationFetch<EmailTemplateResponse>(token, "/email/template", {
        method: "PUT",
        body: JSON.stringify(form)
      }),
    onSuccess: async () => {
      setMessage("Template salvo com sucesso.");
      await templateQuery.refetch();
      await previewMutation.mutateAsync();
    },
    onError: (error) => {
      setMessage(error instanceof Error ? error.message : "Falha ao salvar o template.");
    }
  });

  useEffect(() => {
    if (templateQuery.data && !previewMutation.data && !previewMutation.isPending) {
      void previewMutation.mutateAsync().catch(() => undefined);
    }
  }, [previewMutation.data, previewMutation.isPending, templateQuery.data]);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setMessage(null);
    await saveMutation.mutateAsync();
  };

  if (templateQuery.isLoading) {
    return <p className="text-sm text-ink/70">Carregando template de e-mail...</p>;
  }

  if (templateQuery.error || !templateQuery.data) {
    return <p className="text-sm text-red-700">Falha ao carregar o template operacional.</p>;
  }

  const supportedVariables = templateQuery.data.supportedVariables;
  const preview = previewMutation.data?.preview;

  return (
    <section className="space-y-4">
      <PageHeader
        eyebrow="Operação"
        title="E-mail operacional"
        description="Template customizado opcional. O envio operacional pode usar o template padrão fixo do backend."
      />

      <Panel className="p-4">
        <p className="ui-kicker">Leitura operacional dos status</p>
        <div className="mt-3 flex flex-wrap gap-2">
          <Badge tone="warning">Aceito pelo provider</Badge>
          <Badge tone="warning">Enfileirado no provider</Badge>
          <Badge tone="success">Enviado pelo provider</Badge>
          <Badge tone="success">Entregue</Badge>
          <Badge tone="danger">Falhou</Badge>
          <Badge tone="danger">Rejeitado</Badge>
          <Badge tone="success">Inbox confirmado manualmente</Badge>
        </div>
        <p className="mt-3 text-sm text-ink/70">
          Se o dispatch estiver em `ACCEPTED` com `providerDeliveryStage=PROVIDER_QUEUED`, a leitura correta é:
          "Aceito pela Locaweb, mas ainda enfileirado. Não há confirmação de entrega."
        </p>
        <p className="mt-2 text-sm text-ink/70">
          Modo atual do template: {templateQuery.data.customTemplateEnabled ? "customizado opcional" : "padrão backend fixo"}.
        </p>
      </Panel>

      <div className="grid gap-4 xl:grid-cols-[1.2fr_0.8fr]">
        <form onSubmit={handleSubmit} className="space-y-4">
          <Panel className="p-4">
            <div className="grid gap-3 md:grid-cols-2">
              <label>
                <span className="ui-label">Nome do template</span>
                <input className="ui-input" value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} required />
              </label>
              <label>
                <span className="ui-label">Assunto</span>
                <input className="ui-input" value={form.subject} onChange={(event) => setForm({ ...form, subject: event.target.value })} required />
              </label>
            </div>
            <div className="mt-3 grid gap-3">
              <label>
                <span className="ui-label">Saudação</span>
                <textarea className="ui-input min-h-[96px]" value={form.greeting} onChange={(event) => setForm({ ...form, greeting: event.target.value })} />
              </label>
              <label>
                <span className="ui-label">Corpo</span>
                <textarea className="ui-input min-h-[220px]" value={form.body} onChange={(event) => setForm({ ...form, body: event.target.value })} required />
              </label>
              <label>
                <span className="ui-label">Assinatura</span>
                <textarea className="ui-input min-h-[96px]" value={form.signature} onChange={(event) => setForm({ ...form, signature: event.target.value })} />
              </label>
            </div>
          </Panel>

          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={saveMutation.isPending}>
              {saveMutation.isPending ? "Salvando..." : "Salvar template"}
            </Button>
            <Button
              type="button"
              variant="secondary"
              disabled={previewMutation.isPending}
              onClick={() => {
                setMessage(null);
                void previewMutation.mutateAsync().catch((error) => {
                  setMessage(error instanceof Error ? error.message : "Falha ao gerar preview.");
                });
              }}
            >
              {previewMutation.isPending ? "Atualizando preview..." : "Atualizar preview"}
            </Button>
          </div>
          {message ? <p className="text-sm text-ink/70">{message}</p> : null}
        </form>

        <div className="space-y-4">
          <Panel className="p-4">
            <p className="ui-kicker">Variáveis disponíveis</p>
            <div className="mt-3 space-y-2">
              {supportedVariables.map((variable) => (
                <SoftPanel key={variable.key} className="p-3">
                  <p className="text-sm font-medium text-ink">{variable.placeholder}</p>
                  <p className="mt-1 text-xs text-ink/60">{variable.aliases.join(", ")} · {variable.description}</p>
                </SoftPanel>
              ))}
            </div>
          </Panel>

          <Panel className="p-4">
            <p className="ui-kicker">Preview</p>
            <div className="mt-3 space-y-3">
              <SoftPanel className="p-4">
                <p className="text-xs uppercase tracking-[0.08em] text-ink/60">Assunto renderizado</p>
                <p className="mt-2 text-sm font-medium text-ink">{preview?.subject ?? "Sem preview"}</p>
                <p className="mt-2 text-xs text-ink/60">
                  Origem do preview: {preview?.metadata?.templateMode === "custom" ? "customizado" : "padrão backend"}
                </p>
              </SoftPanel>
              <SoftPanel className="p-4">
                <p className="text-xs uppercase tracking-[0.08em] text-ink/60">Corpo renderizado</p>
                <pre className="mt-2 whitespace-pre-wrap text-sm leading-6 text-ink/80">{preview?.bodyText ?? "Sem preview"}</pre>
              </SoftPanel>
              {Array.isArray(preview?.metadata?.unresolvedPlaceholders) && preview.metadata.unresolvedPlaceholders.length ? (
                <SoftPanel className="p-4">
                  <p className="text-xs uppercase tracking-[0.08em] text-ink/60">Placeholders não resolvidos</p>
                  <p className="mt-2 text-sm text-amber-700">
                    {preview.metadata.unresolvedPlaceholders.join(", ")}
                  </p>
                </SoftPanel>
              ) : null}
            </div>
          </Panel>
        </div>
      </div>
    </section>
  );
}
