export class NormalizedDebtDto {
  id!: string;
  debtType!: string;
  debtYear!: number | null;
  debtReference!: string;
  principalAmount!: number;
  penaltyAmount!: number;
  interestAmount!: number;
  totalAmount!: number;
  dueDate!: string | null;
  metadata!: Record<string, unknown> | null;
  createdAt!: string;
}
