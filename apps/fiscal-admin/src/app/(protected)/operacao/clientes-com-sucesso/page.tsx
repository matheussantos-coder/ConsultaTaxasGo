import { redirect } from "next/navigation";

export default function OperacaoClientesComSucessoPage() {
  redirect("/operacao/execucoes?status=SUCCESS");
}
