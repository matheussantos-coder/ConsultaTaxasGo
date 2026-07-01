import { OperationsSummary } from "../../../components/operations-summary";

export default function ObservabilidadePage() {
  return (
    <section className="space-y-4">
      <p className="text-sm uppercase tracking-[0.3em] text-moss">Observabilidade</p>
      <h2 className="text-3xl font-semibold">Eventos, filas e worker heartbeat</h2>
      <OperationsSummary view="observability" />
    </section>
  );
}
