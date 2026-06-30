import { OperationBatchClientsPage } from "../../../../../components/operation/operation-batch-clients-page";

export default async function OperacaoLotePage({
  params
}: {
  params: Promise<{ batchId: string }>;
}) {
  const { batchId } = await params;
  return <OperationBatchClientsPage batchId={batchId} />;
}
