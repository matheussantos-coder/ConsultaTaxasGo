import { ConsultationForm } from "../../../components/consultation-form";

export default function ConsultasPage() {
  return (
    <section className="space-y-6">
      <header className="space-y-2">
        <p className="text-sm uppercase tracking-[0.3em] text-moss">Consultas</p>
        <h2 className="text-3xl font-semibold">Nova consulta operacional</h2>
        <p className="max-w-3xl text-sm text-ink/70">
          Cria a consulta, persiste request bruto, enfileira o job e redireciona para a timeline completa.
        </p>
      </header>

      <ConsultationForm />
    </section>
  );
}
