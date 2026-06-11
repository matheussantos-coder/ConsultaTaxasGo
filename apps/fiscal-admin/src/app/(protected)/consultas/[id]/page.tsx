import { ConsultationDetails } from "../../../../components/consultation-details";

export default async function ConsultationDetailsPage({
  params
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;

  return (
    <section className="space-y-6">
      <header className="space-y-2">
        <p className="text-sm uppercase tracking-[0.3em] text-moss">Consulta</p>
        <h2 className="text-3xl font-semibold">Detalhes da execucao</h2>
      </header>

      <ConsultationDetails id={id} />
    </section>
  );
}
