"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiBaseUrl } from "../lib/api";
import { useAuthStore } from "../stores/auth-store";

interface OperationsSummaryPayload {
  consultations: {
    activeCount: number;
    recent: Array<{
      id: string;
      status: string;
      providerCode: string;
      municipalRegistration: string;
      updatedAt: string;
      debtsCount: number;
      evidencesCount: number;
      errorMessage: string | null;
    }>;
  };
  providers: Array<{ id: string; code: string; name: string; status: string; updatedAt: string }>;
  worker: {
    healthy: boolean;
    lastHeartbeatAt: string | null;
    heartbeats: Array<{ workerId: string; service: string; lastSeenAt: string; stale: boolean }>;
  };
  queues: {
    consultation: Record<string, number>;
    dlq: Record<string, number>;
  };
  dailyBatches: DailyBatchRun[];
  failures: Array<{
    id: string;
    providerCode: string | null;
    type: string;
    message: string;
    createdAt: string;
  }>;
}

interface DailyBatchRun {
  id: string;
  scheduledFor: string;
  startedAt: string | null;
  finishedAt: string | null;
  status: string;
  provider: string;
  city: string;
  totalItems: number;
  successCount: number;
  failedCount: number;
  timeoutCount: number;
  manualReviewCount: number;
  skippedCount: number;
  pendingCount: number;
  summaryEmail: {
    id: string;
    status: string;
    to: string[];
    cc: string[] | null;
    generatedAt: string;
    sentAt: string | null;
    errorCode: string | null;
    errorMessage: string | null;
    automatic: boolean;
  } | null;
  manualReviewItems: DailyBatchItem[];
}

interface DailyBatchItem {
  id: string;
  clientId: string;
  clientName: string | null;
  provider: string;
  status: string;
  consultationId: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  attempts: number;
  updatedAt: string;
}

export function OperationsSummary({ view }: { view: "dashboard" | "providers" | "observability" }) {
  const token = useAuthStore((state) => state.token);
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ["operations-summary"],
    queryFn: async () => {
      const response = await fetch(`${apiBaseUrl}/api/v1/operations/summary`, {
        headers: {
          authorization: `Bearer ${token}`
        }
      });

      if (!response.ok) {
        throw new Error("Nao foi possivel carregar a visao operacional");
      }

      return response.json() as Promise<OperationsSummaryPayload>;
    },
    enabled: Boolean(token),
    refetchInterval: 15000
  });
  const postOperation = useMutation({
    mutationFn: async (path: string) => {
      const response = await fetch(`${apiBaseUrl}${path}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`
        }
      });

      if (!response.ok) {
        throw new Error("Nao foi possivel executar a acao operacional");
      }

      return response.json();
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["operations-summary"] });
    }
  });

  if (query.isLoading) {
    return <Panel>Carregando leitura operacional...</Panel>;
  }

  if (query.error) {
    return <Panel tone="error">{query.error instanceof Error ? query.error.message : "Falha operacional"}</Panel>;
  }

  if (!query.data) {
    return <Panel>Nenhum dado operacional retornado.</Panel>;
  }

  if (view === "providers") {
    return (
      <div className="grid gap-4 md:grid-cols-2">
        {query.data.providers.map((provider) => (
          <Panel key={provider.id}>
            <p className="text-xs uppercase tracking-[0.25em] text-moss">{provider.code}</p>
            <h3 className="mt-2 text-xl font-semibold">{provider.name}</h3>
            <p className="mt-2 text-sm text-ink/70">Status: {provider.status}</p>
            <p className="text-sm text-ink/70">Atualizado: {formatDate(provider.updatedAt)}</p>
          </Panel>
        ))}
      </div>
    );
  }

  if (view === "observability") {
    return (
      <div className="space-y-4">
        <div className="grid gap-4 md:grid-cols-3">
          <Metric label="Worker" value={query.data.worker.healthy ? "saudavel" : "stale"} tone={query.data.worker.healthy ? "ok" : "error"} />
          <Metric label="Fila aguardando" value={String(query.data.queues.consultation.waiting ?? 0)} />
          <Metric label="DLQ" value={String(query.data.queues.dlq.waiting ?? 0)} tone={(query.data.queues.dlq.waiting ?? 0) > 0 ? "warn" : "ok"} />
        </div>
        <Panel>
          <h3 className="text-lg font-semibold">Heartbeats</h3>
          <div className="mt-3 space-y-2 text-sm">
            {query.data.worker.heartbeats.map((heartbeat) => (
              <p key={heartbeat.workerId} className="flex flex-wrap justify-between gap-2 border-b border-ink/10 pb-2">
                <span>{heartbeat.service}</span>
                <span>{heartbeat.stale ? "stale" : "ativo"} · {formatDate(heartbeat.lastSeenAt)}</span>
              </p>
            ))}
          </div>
        </Panel>
        <DailyBatchPanel
          batches={query.data.dailyBatches}
          onReprocessItem={(itemId) => postOperation.mutate(`/api/v1/operations/daily-batch-items/${itemId}/reprocess`)}
          onReprocessErrors={(batchId) => postOperation.mutate(`/api/v1/operations/daily-batches/${batchId}/reprocess-errors`)}
          onStartManual={() => postOperation.mutate("/api/v1/operations/daily-batches")}
          onSendSummary={(batchId) => postOperation.mutate(`/api/v1/operations/daily-batches/${batchId}/send-summary-email`)}
          busy={postOperation.isPending}
          error={postOperation.error instanceof Error ? postOperation.error.message : null}
        />
        <Failures failures={query.data.failures} />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="grid gap-4 md:grid-cols-4">
        <Metric label="Consultas ativas" value={String(query.data.consultations.activeCount)} />
        <Metric label="Providers" value={String(query.data.providers.length)} />
        <Metric label="Worker" value={query.data.worker.healthy ? "ok" : "stale"} tone={query.data.worker.healthy ? "ok" : "error"} />
        <Metric label="Falhas recentes" value={String(query.data.failures.length)} tone={query.data.failures.length > 0 ? "warn" : "ok"} />
      </div>
      <Panel>
        <h3 className="text-lg font-semibold">Consultas recentes</h3>
        <div className="mt-3 space-y-3">
          {query.data.consultations.recent.map((consultation) => (
            <div key={consultation.id} className="rounded-2xl bg-shell p-4 text-sm">
              <div className="flex flex-wrap justify-between gap-2">
                <span className="font-medium">{consultation.providerCode} · {consultation.municipalRegistration}</span>
                <span>{consultation.status}</span>
              </div>
              <p className="mt-1 text-ink/60">
                Debitos: {consultation.debtsCount} · Evidencias: {consultation.evidencesCount} · {formatDate(consultation.updatedAt)}
              </p>
              {consultation.errorMessage ? <p className="mt-1 text-red-700">{consultation.errorMessage}</p> : null}
            </div>
          ))}
        </div>
      </Panel>
      <DailyBatchPanel
        batches={query.data.dailyBatches}
        onReprocessItem={(itemId) => postOperation.mutate(`/api/v1/operations/daily-batch-items/${itemId}/reprocess`)}
        onReprocessErrors={(batchId) => postOperation.mutate(`/api/v1/operations/daily-batches/${batchId}/reprocess-errors`)}
        onStartManual={() => postOperation.mutate("/api/v1/operations/daily-batches")}
        onSendSummary={(batchId) => postOperation.mutate(`/api/v1/operations/daily-batches/${batchId}/send-summary-email`)}
        busy={postOperation.isPending}
        error={postOperation.error instanceof Error ? postOperation.error.message : null}
      />
    </div>
  );
}

function Metric({ label, value, tone = "neutral" }: { label: string; value: string; tone?: "neutral" | "ok" | "warn" | "error" }) {
  const toneClass = {
    neutral: "bg-white",
    ok: "bg-green-50",
    warn: "bg-amber-50",
    error: "bg-red-50"
  }[tone];

  return (
    <div className={`rounded-[2rem] border border-ink/10 p-5 shadow-sm ${toneClass}`}>
      <p className="text-xs uppercase tracking-[0.25em] text-ink/50">{label}</p>
      <p className="mt-2 text-2xl font-semibold">{value}</p>
    </div>
  );
}

function Failures({ failures }: { failures: OperationsSummaryPayload["failures"] }) {
  return (
    <Panel>
      <h3 className="text-lg font-semibold">Ultimas falhas</h3>
      <div className="mt-3 space-y-2 text-sm">
        {failures.map((failure) => (
          <p key={failure.id} className="rounded-2xl bg-shell p-3">
            {failure.providerCode ?? "provider"} · {failure.type} · {failure.message}
          </p>
        ))}
        {!failures.length ? <p className="text-ink/60">Sem falhas recentes.</p> : null}
      </div>
    </Panel>
  );
}

function DailyBatchPanel({
  batches,
  onReprocessItem,
  onReprocessErrors,
  onStartManual,
  onSendSummary,
  busy,
  error
}: {
  batches: DailyBatchRun[];
  onReprocessItem: (itemId: string) => void;
  onReprocessErrors: (batchId: string) => void;
  onStartManual: () => void;
  onSendSummary: (batchId: string) => void;
  busy: boolean;
  error: string | null;
}) {
  const current = batches[0] ?? null;

  return (
    <Panel>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-xs uppercase tracking-[0.25em] text-moss">Execucao diaria</p>
          <h3 className="mt-2 text-lg font-semibold">
            {current ? `${current.city} · ${current.status}` : "Nenhum lote diario encontrado"}
          </h3>
          {current ? (
            <p className="mt-1 text-sm text-ink/60">
              Inicio previsto: {formatDate(current.scheduledFor)}
              {current.startedAt ? ` · Iniciado: ${formatDate(current.startedAt)}` : ""}
            </p>
          ) : null}
        </div>
        <button
          type="button"
          onClick={onStartManual}
          disabled={busy}
          className="rounded-full bg-ink px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
        >
          Iniciar lote manual
        </button>
      </div>

      {error ? <p className="mt-3 rounded-2xl bg-red-50 p-3 text-sm text-red-700">{error}</p> : null}

      {current ? (
        <>
          <div className="mt-4 grid gap-3 md:grid-cols-6">
            <SmallMetric label="Total" value={current.totalItems} />
            <SmallMetric label="Concluidos" value={current.successCount + current.failedCount + current.timeoutCount + current.manualReviewCount + current.skippedCount} />
            <SmallMetric label="Sucesso" value={current.successCount} tone="ok" />
            <SmallMetric label="Falha" value={current.failedCount} tone={current.failedCount > 0 ? "error" : "neutral"} />
            <SmallMetric label="Timeout" value={current.timeoutCount} tone={current.timeoutCount > 0 ? "warn" : "neutral"} />
            <SmallMetric label="Pendentes" value={current.pendingCount} />
          </div>
          <div className="mt-3 grid gap-3 md:grid-cols-2">
            <SmallMetric label="Revisao manual" value={current.manualReviewCount} tone={current.manualReviewCount > 0 ? "warn" : "ok"} />
            <SmallMetric label="Provider/cidade" value={current.provider} />
          </div>
          <div className="mt-4 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => onReprocessErrors(current.id)}
              disabled={busy || current.manualReviewCount + current.failedCount + current.timeoutCount === 0}
              className="rounded-full border border-ink/20 px-4 py-2 text-sm disabled:opacity-50"
            >
              Reprocessar erros do lote
            </button>
            <button
              type="button"
              onClick={() => onSendSummary(current.id)}
              disabled={busy}
              className="rounded-full border border-ink/20 px-4 py-2 text-sm disabled:opacity-50"
            >
              {current.summaryEmail ? "Reenviar resumo" : "Enviar resumo agora"}
            </button>
          </div>

          <div className="mt-4 rounded-2xl bg-shell p-4 text-sm">
            <h4 className="font-semibold">Resumo por e-mail</h4>
            {current.summaryEmail ? (
              <div className="mt-2 space-y-1 text-ink/70">
                <p>Status: {current.summaryEmail.status}</p>
                <p>Destinatários: {current.summaryEmail.to.join(", ") || "não informados"}</p>
                <p>Gerado: {formatDate(current.summaryEmail.generatedAt)}{current.summaryEmail.sentAt ? ` · Enviado: ${formatDate(current.summaryEmail.sentAt)}` : ""}</p>
                {current.summaryEmail.errorMessage ? <p className="text-red-700">Último resultado: {current.summaryEmail.errorCode ?? "erro"} · {current.summaryEmail.errorMessage}</p> : <p>Último resultado: {current.summaryEmail.status}</p>}
              </div>
            ) : <p className="mt-2 text-ink/60">Resumo ainda não gerado.</p>}
          </div>

          <div className="mt-5">
            <h4 className="font-semibold">Ultimos itens em revisao</h4>
            <div className="mt-2 space-y-2">
              {current.manualReviewItems.map((item) => (
                <div key={item.id} className="rounded-2xl bg-shell p-3 text-sm">
                  <div className="flex flex-wrap justify-between gap-2">
                    <span>{item.provider} · {item.clientName ?? item.clientId}</span>
                    <span>{item.status}</span>
                  </div>
                  <p className="mt-1 text-ink/60">
                    Tentativas: {item.attempts} · {item.errorCode ?? "sem codigo"} · {formatDate(item.updatedAt)}
                  </p>
                  {item.errorMessage ? <p className="mt-1 text-red-700">{item.errorMessage}</p> : null}
                  <button
                    type="button"
                    onClick={() => onReprocessItem(item.id)}
                    disabled={busy}
                    className="mt-2 rounded-full border border-ink/20 px-3 py-1 text-xs disabled:opacity-50"
                  >
                    Reprocessar cliente
                  </button>
                </div>
              ))}
              {!current.manualReviewItems.length ? <p className="text-sm text-ink/60">Sem itens em revisao manual.</p> : null}
            </div>
          </div>
        </>
      ) : null}

      <div className="mt-5">
        <h4 className="font-semibold">Historico dos lotes diarios</h4>
        <div className="mt-2 space-y-2 text-sm">
          {batches.map((batch) => (
            <p key={batch.id} className="flex flex-wrap justify-between gap-2 rounded-2xl bg-shell p-3">
              <span>{formatDate(batch.scheduledFor)} · {batch.status}</span>
              <span>{batch.successCount} sucesso · {batch.manualReviewCount} revisao · {batch.pendingCount} pendentes</span>
            </p>
          ))}
          {!batches.length ? <p className="text-ink/60">Sem historico.</p> : null}
        </div>
      </div>
    </Panel>
  );
}

function SmallMetric({
  label,
  value,
  tone = "neutral"
}: {
  label: string;
  value: string | number;
  tone?: "neutral" | "ok" | "warn" | "error";
}) {
  const toneClass = {
    neutral: "bg-shell",
    ok: "bg-green-50",
    warn: "bg-amber-50",
    error: "bg-red-50"
  }[tone];

  return (
    <div className={`rounded-2xl p-3 ${toneClass}`}>
      <p className="text-[0.65rem] uppercase tracking-[0.2em] text-ink/50">{label}</p>
      <p className="mt-1 text-lg font-semibold">{value}</p>
    </div>
  );
}

function Panel({ children, tone = "default" }: { children: React.ReactNode; tone?: "default" | "error" }) {
  return (
    <div className={`rounded-[2rem] border p-6 shadow-sm ${tone === "error" ? "border-red-200 bg-red-50" : "border-ink/10 bg-white"}`}>
      {children}
    </div>
  );
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat("pt-BR", {
    dateStyle: "short",
    timeStyle: "short"
  }).format(new Date(value));
}
