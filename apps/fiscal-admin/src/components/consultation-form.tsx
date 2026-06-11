"use client";

import { FormEvent, useState } from "react";
import { useRouter } from "next/navigation";
import { useAuthStore } from "../stores/auth-store";
import { apiBaseUrl } from "../lib/api";

export function ConsultationForm() {
  const router = useRouter();
  const token = useAuthStore((state) => state.token);
  const [providerCode, setProviderCode] = useState("goiania");
  const [municipalRegistration, setMunicipalRegistration] = useState("demo-001");
  const [metadata, setMetadata] = useState(
    '{\n  "requestedBy": "frontend",\n  "safeReconMode": true,\n  "safeDownloadMode": true,\n  "safePdfMode": true,\n  "enableSafeReplay": false,\n  "taxpayerName": "",\n  "recaptchaToken": "",\n  "paymentDate": ""\n}'
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitting(true);
    setError(null);

    try {
      const parsedMetadata = metadata.trim() ? JSON.parse(metadata) : undefined;
      const response = await fetch(`${apiBaseUrl}/api/v1/consultations`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
          "x-correlation-id": `frontend-${Date.now()}`
        },
        body: JSON.stringify({
          providerCode,
          municipalRegistration,
          metadata: parsedMetadata
        })
      });

      if (!response.ok) {
        const payload = (await response.json()) as { message?: string };
        throw new Error(payload.message ?? "Falha ao criar consulta");
      }

      const payload = (await response.json()) as { id: string };
      router.push(`/consultas/${payload.id}`);
    } catch (submissionError) {
      setError(
        submissionError instanceof Error
          ? submissionError.message
          : "Falha inesperada ao criar consulta"
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="grid gap-4 rounded-[2rem] border border-ink/10 bg-white p-6 shadow-sm">
      <div className="grid gap-2">
        <label className="text-xs uppercase tracking-[0.3em] text-moss">Provider</label>
        <select
          value={providerCode}
          onChange={(event) => setProviderCode(event.target.value)}
          className="rounded-2xl border border-ink/15 bg-shell px-4 py-3"
        >
          <option value="goiania">Goiania Real</option>
          <option value="aparecida">Aparecida de Goiania</option>
        </select>
      </div>

      <div className="grid gap-2">
        <label className="text-xs uppercase tracking-[0.3em] text-moss">Inscricao Municipal</label>
        <input
          value={municipalRegistration}
          onChange={(event) => setMunicipalRegistration(event.target.value)}
          className="rounded-2xl border border-ink/15 bg-shell px-4 py-3"
          placeholder="10404401360133 ou demo-001"
          required
        />
      </div>

      <div className="grid gap-2">
        <label className="text-xs uppercase tracking-[0.3em] text-moss">Metadata JSON</label>
        <textarea
          value={metadata}
          onChange={(event) => setMetadata(event.target.value)}
          className="min-h-32 rounded-2xl border border-ink/15 bg-shell px-4 py-3 font-mono text-sm"
        />
      </div>

      {error ? <p className="text-sm text-red-700">{error}</p> : null}

      <button
        type="submit"
        disabled={submitting}
        className="rounded-2xl bg-ink px-5 py-3 text-sm font-medium text-white transition hover:bg-ember disabled:cursor-wait disabled:opacity-70"
      >
        {submitting ? "Enfileirando consulta..." : "Criar consulta"}
      </button>
    </form>
  );
}
