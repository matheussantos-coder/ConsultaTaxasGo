"use client";

import { useQuery } from "@tanstack/react-query";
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
  failures: Array<{
    id: string;
    providerCode: string | null;
    type: string;
    message: string;
    createdAt: string;
  }>;
}

export function OperationsSummary({ view }: { view: "dashboard" | "providers" | "observability" }) {
  const token = useAuthStore((state) => state.token);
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
