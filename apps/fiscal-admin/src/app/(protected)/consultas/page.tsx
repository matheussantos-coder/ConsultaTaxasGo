import { ConsultationForm } from "../../../components/consultation-form";
import { PageHeader } from "../../../components/ui/page-header";

export default function ConsultasPage() {
  return (
    <section className="space-y-4">
      <PageHeader
        eyebrow="Consultas"
        title="Nova consulta operacional"
        description="Cria a consulta, persiste o request bruto, enfileira o job e redireciona para a timeline completa."
      />
      <ConsultationForm />
    </section>
  );
}
