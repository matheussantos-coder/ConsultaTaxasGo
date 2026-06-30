import { OperationExecutionDetail } from "../../../../../components/operation/operation-execution-detail";

export default async function OperacaoExecucaoDetalhePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <OperationExecutionDetail id={id} />;
}
