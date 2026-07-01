import { OperationsSummary } from "../../../components/operations-summary";

export default function DashboardPage() {
  return (
    <section className="space-y-6">
      <header>
        <p className="text-sm uppercase tracking-[0.3em] text-moss">Dashboard</p>
        <h2 className="mt-2 text-3xl font-semibold">Visao operacional consolidada</h2>
      </header>
      <OperationsSummary view="dashboard" />
    </section>
  );
}
