import { redirect } from "next/navigation";

export default function OperacaoRevisaoManualPage() {
  redirect("/operacao/execucoes?hasError=true");
}
