"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { isUsableAdminToken, useAuthStore } from "../stores/auth-store";
import { apiBaseUrl } from "../lib/api";

interface ConsultationDetailsProps {
  id: string;
}

interface ConsultationEvent {
  id: string;
  type: string;
  message: string;
  createdAt: string;
  metadata?: Record<string, unknown> | null;
}

interface ConsultationEvidence {
  id: string;
  providerCode: string;
  evidenceType: string;
  filePath: string;
  checksum: string;
  mimeType: string;
  metadata: Record<string, unknown> | null;
  createdAt: string;
}

interface ConsultationDetailsResponse {
  id: string;
  status: string;
  retryCount: number;
  correlationId: string;
  municipalRegistration: string;
  providerCode: string;
  metadata: Record<string, unknown> | null;
  queuedAt: string;
  startedAt: string | null;
  completedAt: string | null;
  failedAt: string | null;
  debts: Array<{
    id: string;
    debtType: string;
    debtYear: number | null;
    debtReference: string;
    totalAmount: number;
    principalAmount: number;
    penaltyAmount: number;
    interestAmount: number;
    dueDate: string | null;
    metadata: Record<string, unknown> | null;
  }>;
  evidences: ConsultationEvidence[];
  networkTraces: Array<{
    id: string;
    traceType: string;
    requestUrl: string;
    requestMethod: string;
    responseStatus: number | null;
    responseBodyPreview: string | null;
    createdAt: string;
  }>;
  portalMappings: Array<{
    id: string;
    mappingStage: string;
    routeUrl: string;
    pageTitle: string | null;
    hiddenFields: Record<string, unknown> | null;
    metadata: Record<string, unknown> | null;
    createdAt: string;
  }>;
  replayAttempts: Array<{
    id: string;
    status: string;
    requestUrl: string;
    requestMethod: string;
    responseStatus: number | null;
    createdAt: string;
  }>;
  replayResults: Array<{
    id: string;
    status: string;
    requestUrl: string;
    requestMethod: string;
    responseStatus: number | null;
    durationMs: number | null;
    responseBodyPreview: string | null;
    createdAt: string;
  }>;
  checkpointStates: Array<{
    id: string;
    checkpointKey: string;
    stage: string;
    status: string;
    createdAt: string;
  }>;
  captchaSolverAttempts: Array<{
    id: string;
    solverProvider: string;
    captchaType: string;
    requestId: string | null;
    tokenReceived: boolean;
    success: boolean;
    failureReason: string | null;
    latencyMs: number | null;
    cost: number | null;
    metadata: Record<string, unknown> | null;
    createdAt: string;
    updatedAt: string;
  }>;
  pdfInterceptions: Array<{
    id: string;
    status: string;
    requestUrl: string;
    finalUrl: string | null;
    fileName: string | null;
    contentType: string | null;
    contentLength: number | null;
    createdAt: string;
  }>;
  responseDiffs: Array<{
    id: string;
    diffKey: string;
    leftSource: string;
    rightSource: string;
    status: string;
    summary: string | null;
    diffJson: Record<string, unknown> | null;
    createdAt: string;
  }>;
  protocolSteps: Array<{
    id: string;
    stepKey: string;
    stepKind: string;
    sequence: number;
    requestUrl: string | null;
    requestMethod: string | null;
    responseStatus: number | null;
    responseBodyPreview: string | null;
    createdAt: string;
  }>;
  events: ConsultationEvent[];
}

interface RealtimePayload {
  event: string;
  consultationId: string;
  correlationId: string;
  status: string;
  retryCount: number;
  type: string;
  payload: {
    message: string;
    metadata?: Record<string, unknown>;
  };
}

const emailTestModeEnabled = (process.env.NEXT_PUBLIC_EMAIL_TEST_MODE ?? "true").toLowerCase() === "true";

function fileLabel(path: string): string {
  if (!path.trim()) {
    return "Arquivo";
  }

  const normalized = path.replace(/\\/g, "/");
  const segments = normalized.split("/").filter(Boolean);
  return segments[segments.length - 1] ?? "Arquivo";
}

export function ConsultationDetails({ id }: ConsultationDetailsProps) {
  const token = useAuthStore((state) => state.token);
  const hydrated = useAuthStore((state) => state.hydrated);
  const [liveState, setLiveState] = useState<ConsultationDetailsResponse | null>(null);
  const [streamState, setStreamState] = useState<"connecting" | "live" | "stale" | "closed">("connecting");
  const [autoDispatchFeedback, setAutoDispatchFeedback] = useState<string | null>(null);
  const reconnectTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const { data, isLoading, error } = useQuery({
    queryKey: ["consultation", id],
    queryFn: async () => {
      const response = await fetch(`${apiBaseUrl}/api/v1/consultations/${id}`, {
        headers: {
          authorization: `Bearer ${token}`
        }
      });

      if (!response.ok) {
        throw new Error("Nao foi possivel carregar a consulta");
      }

      return response.json() as Promise<ConsultationDetailsResponse>;
    },
    enabled: hydrated && isUsableAdminToken(token),
    staleTime: Infinity
  });

  const autoDispatchMutation = useMutation({
    mutationFn: async () => {
      const response = await fetch(`${apiBaseUrl}/api/v1/email-dispatches/auto/from-consultation/${id}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json"
        },
        body: JSON.stringify({})
      });

      const payload = await response.json();
      if (!response.ok) {
        throw new Error(payload?.message ?? "Nao foi possivel disparar o email automatico");
      }

      return payload as {
        created: boolean;
        sent: boolean;
        skipped: boolean;
        reason: string | null;
        dispatch: { id: string; status: string; providerMessageId: string | null } | null;
        effectiveRecipient: string[];
      };
    },
    onSuccess: (payload) => {
      const recipient = payload.effectiveRecipient?.join(", ") || "-";
      if (payload.skipped) {
        setAutoDispatchFeedback(`Auto-dispatch ignorado: ${payload.reason ?? "sem motivo"} | destino efetivo: ${recipient}`);
        return;
      }

      setAutoDispatchFeedback(
        `Dispatch ${payload.created ? "criado" : "reutilizado"}${payload.sent ? " e enviado" : ""} | status ${
          payload.dispatch?.status ?? "-"
        } | destino efetivo: ${recipient}`
      );
    },
    onError: (mutationError) => {
      setAutoDispatchFeedback(mutationError instanceof Error ? mutationError.message : "Falha ao disparar email");
    }
  });

  useEffect(() => {
    if (data) {
      setLiveState(data);
    }
  }, [data]);

  useEffect(() => {
    if (!token || !data) {
      return;
    }

    let aborted = false;
    const abortController = new AbortController();

    const connect = async () => {
      try {
        setStreamState("connecting");

        const response = await fetch(`${apiBaseUrl}/api/v1/consultations/${id}/stream`, {
          headers: {
            authorization: `Bearer ${token}`
          },
          signal: abortController.signal
        });

        if (!response.ok || !response.body) {
          throw new Error("Nao foi possivel abrir o stream realtime");
        }

        setStreamState("live");

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        while (!aborted) {
          const { done, value } = await reader.read();

          if (done) {
            break;
          }

          buffer += decoder.decode(value, { stream: true });
          const chunks = buffer.split("\n\n");
          buffer = chunks.pop() ?? "";

          for (const chunk of chunks) {
            const parsed = parseSseChunk(chunk);

            if (!parsed || parsed.event === "heartbeat") {
              continue;
            }

            applyRealtimeUpdate(parsed);
          }
        }
      } catch {
        if (!aborted) {
          setStreamState("stale");
          reconnectTimer.current = setTimeout(() => {
            void connect();
          }, 3000);
        }
      }
    };

    const applyRealtimeUpdate = (payload: RealtimePayload) => {
      setStreamState("live");
      setLiveState((current) => {
        if (!current) {
          return current;
        }

        const eventId = `${payload.type}-${current.events.length + 1}-${Date.now()}`;
        const nextEvent: ConsultationEvent = {
          id: eventId,
          type: payload.type,
          message: payload.payload.message,
          createdAt: new Date().toISOString()
        };

        const nextEvents = current.events.some((event) => event.type === nextEvent.type && event.message === nextEvent.message)
          ? current.events
          : [...current.events, nextEvent];

        return {
          ...current,
          status: payload.status,
          retryCount: payload.retryCount,
          events: nextEvents
        };
      });
    };

    void connect();

    return () => {
      aborted = true;
      abortController.abort();
      if (reconnectTimer.current) {
        clearTimeout(reconnectTimer.current);
      }
      setStreamState("closed");
    };
  }, [data, id, token]);

  const details = liveState ?? data ?? null;
  const isTerminal = useMemo(
    () => ["SUCCESS", "PARTIAL_SUCCESS", "FAILED", "BLOCKED", "TIMEOUT"].includes(details?.status ?? ""),
    [details?.status]
  );

  if (isLoading) {
    return <p className="text-sm text-ink/70">Carregando timeline da consulta...</p>;
  }

  if (error || !details) {
    return <p className="text-sm text-red-700">Falha ao carregar consulta.</p>;
  }

  const flowMetadata = (details.metadata ?? {}) as Record<string, unknown>;
  const finalDuamEvidence = details.evidences.find((evidence) =>
    ["HTML_DUAM_CAPTURED", "PDF_CAPTURED"].includes(evidence.evidenceType)
  );
  const operationalFingerprints = Array.isArray(flowMetadata.operationalFingerprints)
    ? flowMetadata.operationalFingerprints as Array<Record<string, unknown>>
    : [];
  const artifactEvidences = details.evidences.filter((evidence) =>
    ["HTML_DUAM_CAPTURED", "PDF_CAPTURED", "TRACE_EXPORT", "HAR_EXPORT"].includes(evidence.evidenceType)
  );
  const screenshotEvidences = details.evidences.filter((evidence) => evidence.evidenceType.startsWith("SCREENSHOT_"));

  return (
    <div className="space-y-6">
      <section className="grid gap-4 md:grid-cols-4">
        <MetricCard label="Status" value={details.status} />
        <MetricCard label="Retry Count" value={String(details.retryCount)} />
        <MetricCard label="Realtime" value={streamState.toUpperCase()} />
        <div className="rounded-2xl border border-ink/10 bg-white p-5">
          <p className="text-xs uppercase tracking-[0.3em] text-moss">Correlation</p>
          <p className="mt-3 break-all text-sm font-medium">{details.correlationId}</p>
        </div>
      </section>

      <section className="rounded-[2rem] border border-ink/10 bg-white p-6">
        <p className="text-xs uppercase tracking-[0.3em] text-moss">Consulta</p>
        <div className="mt-4 grid gap-2 text-sm text-ink/75">
          <p>Provider: {details.providerCode}</p>
          <p>Inscricao municipal: {details.municipalRegistration}</p>
          <p>Queued at: {details.queuedAt}</p>
          <p>Started at: {details.startedAt ?? "-"}</p>
          <p>Completed at: {details.completedAt ?? "-"}</p>
          <p>Failed at: {details.failedAt ?? "-"}</p>
          <p>Timeline mode: {isTerminal ? "append-only finalizada" : "append-only em tempo real"}</p>
        </div>
      </section>

      <section className="rounded-[2rem] border border-ink/10 bg-white p-6">
        <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div>
            <p className="text-xs uppercase tracking-[0.3em] text-moss">Email Automatico</p>
            <p className="mt-2 text-sm text-ink/75">
              Ensaio controlado do auto-dispatch a partir desta consulta, sem acoplar o provider municipal ao Email Engine.
            </p>
            {emailTestModeEnabled ? (
              <p className="mt-2 text-sm text-amber-700">
                Modo teste ativo: o e-mail sera enviado para o destinatario de teste configurado.
              </p>
            ) : null}
            {autoDispatchFeedback ? <p className="mt-2 text-sm text-ink/70">{autoDispatchFeedback}</p> : null}
          </div>
          <button
            type="button"
            onClick={() => autoDispatchMutation.mutate()}
            disabled={!token || autoDispatchMutation.isPending}
            className="rounded-full bg-moss px-5 py-3 text-sm font-medium text-white disabled:cursor-not-allowed disabled:opacity-60"
          >
            {autoDispatchMutation.isPending ? "Enviando..." : "Enviar e-mail de taxas"}
          </button>
        </div>
      </section>

      <section className="rounded-[2rem] border border-ink/10 bg-white p-6">
        <p className="text-xs uppercase tracking-[0.3em] text-moss">PortalTributos Official Flow</p>
        <div className="mt-4 grid gap-3 text-sm text-ink/75 md:grid-cols-2">
          <p>Flow mode: {String(flowMetadata.goianiaFlowMode ?? "-")}</p>
          <p>Captcha mode: {String(flowMetadata.captchaMode ?? "-")}</p>
          <p>Captcha provider: {String(flowMetadata.captchaProviderPrimary ?? "-")}</p>
          <p>Extensao no mesmo contexto: {String(flowMetadata.extensionLoadedInConsultationContext ?? "-")}</p>
          <p>Data pagamento: {String(flowMetadata.selectedDueDate ?? flowMetadata.paymentDate ?? "-")}</p>
          <p>Fonte da data: {String(flowMetadata.dueDateSource ?? "-")}</p>
          <p>Estrategia da data: {String(flowMetadata.dueDateSelectionStrategy ?? "-")}</p>
          <p>Data futura valida: {String(flowMetadata.dueDateSelectedIsFuture ?? "-")}</p>
          <p>Debitos detectados: {String(flowMetadata.debtsDetected ?? "-")}</p>
          <p>Quantidade de debitos: {String(flowMetadata.debtsCount ?? "-")}</p>
          <p>Chave DUAM: {String(flowMetadata.duamKey ?? "-")}</p>
          <p>Artefato final: {String(flowMetadata.duamFinalArtifactType ?? "-")}</p>
          <p>Fingerprint hash: {String(flowMetadata.operationalFingerprintHash ?? "-")}</p>
          <p>Origem dataPagamento: {String(flowMetadata.sourceDataPagamento ?? flowMetadata.dueDateSource ?? "-")}</p>
        </div>
        {flowMetadata.duamFinalUrl ? (
          <p className="mt-3 break-all text-xs text-ink/50">DUAM final URL: {String(flowMetadata.duamFinalUrl)}</p>
        ) : null}
        {operationalFingerprints.length ? (
          <pre className="mt-4 overflow-x-auto rounded-2xl bg-shell p-3 text-xs text-ink/70">
            {JSON.stringify(operationalFingerprints, null, 2)}
          </pre>
        ) : null}
        {finalDuamEvidence ? (
          <a
            href={`${apiBaseUrl}/api/v1/consultations/${id}/evidences/${finalDuamEvidence.id}/content`}
            target="_blank"
            rel="noreferrer"
            className="mt-4 inline-flex rounded-full bg-shell px-4 py-2 text-xs text-ink/70"
          >
            abrir artefato final do DUAM
          </a>
        ) : null}
      </section>

      <section className="rounded-[2rem] border border-ink/10 bg-white p-6">
        <p className="text-xs uppercase tracking-[0.3em] text-moss">Resultado Municipal</p>
        <div className="mt-4 grid gap-3 text-sm text-ink/75 md:grid-cols-2">
          <p>Contribuinte: {String(flowMetadata.portalTributosContributorName ?? "-")}</p>
          <p>Quantidade de débitos: {String(flowMetadata.debtsCount ?? details.debts.length)}</p>
        </div>
        {details.debts.length ? (
          <pre className="mt-4 overflow-x-auto rounded-2xl bg-shell p-3 text-xs text-ink/70">
            {JSON.stringify(details.debts.map((debt) => debt.metadata ?? {}), null, 2)}
          </pre>
        ) : (
          <p className="mt-4 text-sm text-ink/60">Nenhum débito retornado nesta execução.</p>
        )}
      </section>

      <section className="rounded-[2rem] border border-ink/10 bg-white p-6">
        <p className="text-xs uppercase tracking-[0.3em] text-moss">Debitos Normalizados</p>
        <div className="mt-4 space-y-3">
          {details.debts.map((debt) => (
            <div key={debt.id} className="rounded-2xl bg-shell p-4 text-sm">
              <p className="font-medium">{debt.debtType} {debt.debtYear ?? "-"}</p>
              <p className="mt-1 text-ink/70">
                Ref: {debt.debtReference} | Total: R$ {debt.totalAmount} | Principal: R$ {debt.principalAmount}
                {debt.dueDate ? ` | ${debt.dueDate}` : ""}
              </p>
              {debt.metadata ? (
                <pre className="mt-3 overflow-x-auto rounded-2xl bg-white/70 p-3 text-xs text-ink/70">
                  {JSON.stringify(debt.metadata, null, 2)}
                </pre>
              ) : null}
            </div>
          ))}
          {!details.debts.length ? (
            <p className="text-sm text-ink/60">Nenhum debito normalizado nesta execucao.</p>
          ) : null}
        </div>
      </section>

      <section className="rounded-[2rem] border border-ink/10 bg-white p-6">
        <p className="text-xs uppercase tracking-[0.3em] text-moss">Artefatos</p>
        <div className="mt-4 grid gap-6 lg:grid-cols-2">
          <div className="space-y-3">
            <p className="text-sm font-medium text-ink">HTML final, PDF e traces</p>
            {artifactEvidences.map((evidence) => (
              <div key={evidence.id} className="rounded-2xl border border-ink/10 p-4 text-sm">
                <div className="flex items-center justify-between gap-3">
                  <p className="font-medium">{evidence.evidenceType}</p>
                  <a
                    href={`${apiBaseUrl}/api/v1/consultations/${id}/evidences/${evidence.id}/content`}
                    target="_blank"
                    rel="noreferrer"
                    className="rounded-full bg-shell px-3 py-1 text-xs text-ink/70"
                  >
                    abrir
                  </a>
                </div>
                <p className="mt-1 text-xs text-ink/50">{evidence.createdAt}</p>
              </div>
            ))}
          </div>
          <div className="space-y-3">
            <p className="text-sm font-medium text-ink">Screenshots</p>
            {screenshotEvidences.map((evidence) => (
              <div key={evidence.id} className="rounded-2xl border border-ink/10 p-4 text-sm">
                <div className="flex items-center justify-between gap-3">
                  <p className="font-medium">{evidence.evidenceType}</p>
                  <a
                    href={`${apiBaseUrl}/api/v1/consultations/${id}/evidences/${evidence.id}/content`}
                    target="_blank"
                    rel="noreferrer"
                    className="rounded-full bg-shell px-3 py-1 text-xs text-ink/70"
                  >
                    abrir
                  </a>
                </div>
                <p className="mt-1 text-xs text-ink/50">{evidence.createdAt}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="rounded-[2rem] border border-ink/10 bg-white p-6">
        <p className="text-xs uppercase tracking-[0.3em] text-moss">Evidencias Operacionais</p>
        <div className="mt-4 space-y-3">
          {details.evidences.map((evidence) => (
            <div key={evidence.id} className="rounded-2xl border border-ink/10 p-4 text-sm">
              <div className="flex items-center justify-between gap-3">
                <p className="font-medium">{evidence.evidenceType}</p>
                <a
                  href={`${apiBaseUrl}/api/v1/consultations/${id}/evidences/${evidence.id}/content`}
                  target="_blank"
                  rel="noreferrer"
                  className="rounded-full bg-shell px-3 py-1 text-xs text-ink/70"
                >
                  abrir
                </a>
              </div>
              <p className="mt-1 text-ink/70">{fileLabel(evidence.filePath)}</p>
              <p className="mt-1 break-all text-xs text-ink/50">{evidence.checksum}</p>
              <p className="mt-2 text-xs text-ink/50">{evidence.createdAt}</p>
            </div>
          ))}
          {!details.evidences.length ? (
            <p className="text-sm text-ink/60">Nenhuma evidencia operacional persistida.</p>
          ) : null}
        </div>
      </section>

      <section className="rounded-[2rem] border border-ink/10 bg-white p-6">
        <p className="text-xs uppercase tracking-[0.3em] text-moss">Network Timeline</p>
        <div className="mt-4 space-y-3">
          {details.networkTraces.map((trace) => (
            <div key={trace.id} className="rounded-2xl border border-ink/10 p-4 text-sm">
              <div className="flex items-center justify-between gap-3">
                <p className="font-medium">{trace.traceType}</p>
                <span className="rounded-full bg-shell px-3 py-1 text-xs text-ink/60">
                  {trace.requestMethod} {trace.responseStatus ?? "-"}
                </span>
              </div>
              <p className="mt-1 break-all text-ink/70">{trace.requestUrl}</p>
              {trace.responseBodyPreview ? (
                <pre className="mt-3 overflow-x-auto rounded-2xl bg-shell p-3 text-xs text-ink/70">
                  {trace.responseBodyPreview}
                </pre>
              ) : null}
              <p className="mt-2 text-xs text-ink/50">{trace.createdAt}</p>
            </div>
          ))}
          {!details.networkTraces.length ? (
            <p className="text-sm text-ink/60">Nenhum trace de rede persistido.</p>
          ) : null}
        </div>
      </section>

      <section className="rounded-[2rem] border border-ink/10 bg-white p-6">
        <p className="text-xs uppercase tracking-[0.3em] text-moss">Portal Mapping</p>
        <div className="mt-4 space-y-3">
          {details.portalMappings.map((mapping) => (
            <div key={mapping.id} className="rounded-2xl border border-ink/10 p-4 text-sm">
              <div className="flex items-center justify-between gap-3">
                <p className="font-medium">{mapping.mappingStage}</p>
                <span className="rounded-full bg-shell px-3 py-1 text-xs text-ink/60">
                  {mapping.pageTitle ?? "sem titulo"}
                </span>
              </div>
              <p className="mt-1 break-all text-ink/70">{mapping.routeUrl}</p>
              {mapping.hiddenFields ? (
                <pre className="mt-3 overflow-x-auto rounded-2xl bg-shell p-3 text-xs text-ink/70">
                  {JSON.stringify(mapping.hiddenFields, null, 2)}
                </pre>
              ) : null}
              <p className="mt-2 text-xs text-ink/50">{mapping.createdAt}</p>
            </div>
          ))}
          {!details.portalMappings.length ? (
            <p className="text-sm text-ink/60">Nenhum portal mapping persistido.</p>
          ) : null}
        </div>
      </section>

      <section className="grid gap-6 lg:grid-cols-2">
        <div className="rounded-[2rem] border border-ink/10 bg-white p-6">
          <p className="text-xs uppercase tracking-[0.3em] text-moss">Captcha Solver</p>
          <div className="mt-4 space-y-3">
            {details.captchaSolverAttempts.map((attempt) => (
              <div key={attempt.id} className="rounded-2xl border border-ink/10 p-4 text-sm">
                <div className="flex items-center justify-between gap-3">
                  <p className="font-medium">{attempt.solverProvider}</p>
                  <span className="rounded-full bg-shell px-3 py-1 text-xs text-ink/60">
                    {attempt.success ? "SUCCESS" : "FAILED"}
                  </span>
                </div>
                <p className="mt-1 text-ink/70">{attempt.captchaType}</p>
                <p className="mt-1 text-xs text-ink/50">Request: {attempt.requestId ?? "-"}</p>
                <p className="mt-1 text-xs text-ink/50">Token: {attempt.tokenReceived ? "recebido" : "nao recebido"}</p>
                <p className="mt-1 text-xs text-ink/50">Latency: {attempt.latencyMs ?? "-"} ms</p>
                <p className="mt-1 text-xs text-ink/50">Failure: {attempt.failureReason ?? "-"}</p>
                {attempt.metadata ? (
                  <pre className="mt-3 overflow-x-auto rounded-2xl bg-shell p-3 text-xs text-ink/70">
                    {JSON.stringify(attempt.metadata, null, 2)}
                  </pre>
                ) : null}
                <p className="mt-2 text-xs text-ink/50">{attempt.createdAt}</p>
              </div>
            ))}
            {!details.captchaSolverAttempts.length ? (
              <p className="text-sm text-ink/60">Nenhuma tentativa de solver captcha persistida.</p>
            ) : null}
          </div>
        </div>

        <div className="rounded-[2rem] border border-ink/10 bg-white p-6">
          <p className="text-xs uppercase tracking-[0.3em] text-moss">Replay Viewer</p>
          <div className="mt-4 space-y-3">
            {details.replayAttempts.map((attempt) => (
              <div key={attempt.id} className="rounded-2xl border border-ink/10 p-4 text-sm">
                <div className="flex items-center justify-between gap-3">
                  <p className="font-medium">{attempt.status}</p>
                  <span className="rounded-full bg-shell px-3 py-1 text-xs text-ink/60">
                    {attempt.requestMethod} {attempt.responseStatus ?? "-"}
                  </span>
                </div>
                <p className="mt-1 break-all text-ink/70">{attempt.requestUrl}</p>
                <p className="mt-2 text-xs text-ink/50">{attempt.createdAt}</p>
              </div>
            ))}
            {!details.replayAttempts.length ? (
              <p className="text-sm text-ink/60">Nenhum replay controlado registrado.</p>
            ) : null}
          </div>
        </div>

        <div className="rounded-[2rem] border border-ink/10 bg-white p-6">
          <p className="text-xs uppercase tracking-[0.3em] text-moss">Safe Checkpoints</p>
          <div className="mt-4 space-y-3">
            {details.checkpointStates.map((checkpoint) => (
              <div key={checkpoint.id} className="rounded-2xl border border-ink/10 p-4 text-sm">
                <div className="flex items-center justify-between gap-3">
                  <p className="font-medium">{checkpoint.stage}</p>
                  <span className="rounded-full bg-shell px-3 py-1 text-xs text-ink/60">
                    {checkpoint.status}
                  </span>
                </div>
                <p className="mt-1 break-all text-ink/70">{checkpoint.checkpointKey}</p>
                <p className="mt-2 text-xs text-ink/50">{checkpoint.createdAt}</p>
              </div>
            ))}
            {!details.checkpointStates.length ? (
              <p className="text-sm text-ink/60">Nenhum checkpoint seguro registrado.</p>
            ) : null}
          </div>
        </div>
      </section>

      <section className="grid gap-6 xl:grid-cols-2">
        <div className="rounded-[2rem] border border-ink/10 bg-white p-6">
          <p className="text-xs uppercase tracking-[0.3em] text-moss">Replay Results</p>
          <div className="mt-4 space-y-3">
            {details.replayResults.map((result) => (
              <div key={result.id} className="rounded-2xl border border-ink/10 p-4 text-sm">
                <div className="flex items-center justify-between gap-3">
                  <p className="font-medium">{result.status}</p>
                  <span className="rounded-full bg-shell px-3 py-1 text-xs text-ink/60">
                    {result.requestMethod} {result.responseStatus ?? "-"}
                  </span>
                </div>
                <p className="mt-1 break-all text-ink/70">{result.requestUrl}</p>
                <p className="mt-1 text-xs text-ink/50">Duration: {result.durationMs ?? "-"} ms</p>
                {result.responseBodyPreview ? (
                  <pre className="mt-3 overflow-x-auto rounded-2xl bg-shell p-3 text-xs text-ink/70">
                    {result.responseBodyPreview}
                  </pre>
                ) : null}
                <p className="mt-2 text-xs text-ink/50">{result.createdAt}</p>
              </div>
            ))}
            {!details.replayResults.length ? (
              <p className="text-sm text-ink/60">Nenhum replay HTTP finalizado.</p>
            ) : null}
          </div>
        </div>

        <div className="rounded-[2rem] border border-ink/10 bg-white p-6">
          <p className="text-xs uppercase tracking-[0.3em] text-moss">PDF Interception</p>
          <div className="mt-4 space-y-3">
            {details.pdfInterceptions.map((pdf) => (
              <div key={pdf.id} className="rounded-2xl border border-ink/10 p-4 text-sm">
                <div className="flex items-center justify-between gap-3">
                  <p className="font-medium">{pdf.status}</p>
                  <span className="rounded-full bg-shell px-3 py-1 text-xs text-ink/60">
                    {pdf.contentType ?? "unknown"}
                  </span>
                </div>
                <p className="mt-1 break-all text-ink/70">{pdf.requestUrl}</p>
                <p className="mt-1 text-xs text-ink/50">Final URL: {pdf.finalUrl ?? "-"}</p>
                <p className="mt-1 text-xs text-ink/50">File: {pdf.fileName ?? "-"}</p>
                <p className="mt-1 text-xs text-ink/50">Size: {pdf.contentLength ?? "-"}</p>
                <p className="mt-2 text-xs text-ink/50">{pdf.createdAt}</p>
              </div>
            ))}
            {!details.pdfInterceptions.length ? (
              <p className="text-sm text-ink/60">Nenhum PDF interceptado.</p>
            ) : null}
          </div>
        </div>
      </section>

      <section className="grid gap-6 xl:grid-cols-2">
        <div className="rounded-[2rem] border border-ink/10 bg-white p-6">
          <p className="text-xs uppercase tracking-[0.3em] text-moss">Response Diff</p>
          <div className="mt-4 space-y-3">
            {details.responseDiffs.map((diff) => (
              <div key={diff.id} className="rounded-2xl border border-ink/10 p-4 text-sm">
                <div className="flex items-center justify-between gap-3">
                  <p className="font-medium">{diff.diffKey}</p>
                  <span className="rounded-full bg-shell px-3 py-1 text-xs text-ink/60">
                    {diff.status}
                  </span>
                </div>
                <p className="mt-1 text-ink/70">{diff.leftSource} vs {diff.rightSource}</p>
                <p className="mt-1 text-xs text-ink/50">{diff.summary ?? "-"}</p>
                {diff.diffJson ? (
                  <pre className="mt-3 overflow-x-auto rounded-2xl bg-shell p-3 text-xs text-ink/70">
                    {JSON.stringify(diff.diffJson, null, 2)}
                  </pre>
                ) : null}
                <p className="mt-2 text-xs text-ink/50">{diff.createdAt}</p>
              </div>
            ))}
            {!details.responseDiffs.length ? (
              <p className="text-sm text-ink/60">Nenhum diff de resposta persistido.</p>
            ) : null}
          </div>
        </div>

        <div className="rounded-[2rem] border border-ink/10 bg-white p-6">
          <p className="text-xs uppercase tracking-[0.3em] text-moss">Protocol Orchestration</p>
          <div className="mt-4 space-y-3">
            {details.protocolSteps.map((step) => (
              <div key={step.id} className="rounded-2xl border border-ink/10 p-4 text-sm">
                <div className="flex items-center justify-between gap-3">
                  <p className="font-medium">{step.sequence}. {step.stepKind}</p>
                  <span className="rounded-full bg-shell px-3 py-1 text-xs text-ink/60">
                    {step.requestMethod ?? "-"} {step.responseStatus ?? "-"}
                  </span>
                </div>
                <p className="mt-1 text-ink/70">{step.stepKey}</p>
                <p className="mt-1 break-all text-xs text-ink/50">{step.requestUrl ?? "-"}</p>
                {step.responseBodyPreview ? (
                  <pre className="mt-3 overflow-x-auto rounded-2xl bg-shell p-3 text-xs text-ink/70">
                    {step.responseBodyPreview}
                  </pre>
                ) : null}
                <p className="mt-2 text-xs text-ink/50">{step.createdAt}</p>
              </div>
            ))}
            {!details.protocolSteps.length ? (
              <p className="text-sm text-ink/60">Nenhum passo protocolar persistido.</p>
            ) : null}
          </div>
        </div>
      </section>

      <section className="rounded-[2rem] border border-ink/10 bg-white p-6">
        <p className="text-xs uppercase tracking-[0.3em] text-moss">Execution Timeline</p>
        <div className="mt-4 space-y-3">
          {details.events.map((event) => (
            <div key={event.id} className="rounded-2xl border border-ink/10 p-4 text-sm">
              <div className="flex items-center justify-between gap-3">
                <p className="font-medium">{event.type}</p>
                <span className="rounded-full bg-shell px-3 py-1 text-xs text-ink/60">
                  {classifyEvent(event.type)}
                </span>
              </div>
              <p className="mt-1 text-ink/70">{event.message}</p>
              {event.metadata ? (
                <pre className="mt-3 overflow-x-auto rounded-2xl bg-shell p-3 text-xs text-ink/70">
                  {JSON.stringify(event.metadata, null, 2)}
                </pre>
              ) : null}
              <p className="mt-2 text-xs text-ink/50">{event.createdAt}</p>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

function MetricCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-2xl border border-ink/10 bg-white p-5">
      <p className="text-xs uppercase tracking-[0.3em] text-moss">{label}</p>
      <p className="mt-3 text-2xl font-semibold">{value}</p>
    </div>
  );
}

function parseSseChunk(chunk: string) {
  const eventLine = chunk.split("\n").find((line) => line.startsWith("event:"));
  const dataLine = chunk.split("\n").find((line) => line.startsWith("data:"));

  if (!eventLine || !dataLine) {
    return null;
  }

  return {
    event: eventLine.replace("event:", "").trim(),
    ...JSON.parse(dataLine.replace("data:", "").trim())
  } as RealtimePayload;
}

function classifyEvent(type: string) {
  if (type.includes("RETRY")) {
    return "retry";
  }

  if (type.includes("TIMEOUT")) {
    return "timeout";
  }

  if (type.includes("DLQ")) {
    return "dlq";
  }

  if (type.includes("STALE")) {
    return "recovery";
  }

  if (type.includes("LOCK")) {
    return "lock";
  }

  if (type.includes("BROWSER") || type.includes("SESSION")) {
    return "browser";
  }

  if (type.includes("CAPTCHA")) {
    return "captcha";
  }

  if (type.includes("PDF")) {
    return "pdf";
  }

  if (type.includes("SCREENSHOT") || type.includes("HTML")) {
    return "evidence";
  }

  return "event";
}
