import { OperationsSummary } from "../../../components/operations-summary";

export default function ProvidersPage() {
  return (
    <section className="space-y-4">
      <p className="text-sm uppercase tracking-[0.3em] text-moss">Providers</p>
      <h2 className="text-3xl font-semibold">Status dos provedores municipais</h2>
      <OperationsSummary view="providers" />
    </section>
  );
}
