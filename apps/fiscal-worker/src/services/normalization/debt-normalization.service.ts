import { Injectable } from "@nestjs/common";
import { ProviderExecutionResult, NormalizedDebtRecord } from "@fiscal/shared";

@Injectable()
export class DebtNormalizationService {
  normalize(result: ProviderExecutionResult): NormalizedDebtRecord[] {
    return result.responsePayload.debts.map((debt) => ({
      debtType: debt.type,
      debtYear: debt.year,
      debtReference: debt.dueDate
        ? `${debt.type}-${debt.year}-${debt.dueDate}`
        : `${debt.type}-${debt.year}`,
      principalAmount: debt.principalAmount ?? debt.amount,
      penaltyAmount: debt.penaltyAmount ?? 0,
      interestAmount: debt.interestAmount ?? 0,
      totalAmount: debt.amount,
      ...(debt.dueDate ? { dueDate: debt.dueDate } : {}),
      metadata: {
        sourceProvider: result.responsePayload.provider,
        ...(typeof debt.installment === "number" ? { installment: debt.installment } : {}),
        ...(typeof debt.rubrica === "number" ? { rubrica: debt.rubrica } : {}),
        ...(typeof debt.refam === "number" ? { refam: debt.refam } : {}),
        ...(debt.municipalKey ? { municipalKey: debt.municipalKey } : {}),
        ...(debt.description ? { description: debt.description } : {})
        ,
        ...(debt.municipalMetadata ?? {})
      }
    }));
  }
}
