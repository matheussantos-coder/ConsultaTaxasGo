import { Card } from "@fiscal/ui";

export default function DashboardPage() {
  return (
    <section className="space-y-6">
      <header>
        <p className="text-sm uppercase tracking-[0.3em] text-moss">Dashboard</p>
        <h2 className="mt-2 text-3xl font-semibold">Visao operacional consolidada</h2>
      </header>
      <div className="grid gap-4 md:grid-cols-3">
        <Card>Tenants, workspaces e jobs serao resumidos aqui.</Card>
        <Card>Health dos servicos e consumo de filas aparecera aqui.</Card>
        <Card>Indicadores de observabilidade avancada entram na fase futura.</Card>
      </div>
    </section>
  );
}
