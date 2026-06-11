import { Injectable } from "@nestjs/common";
import { ProviderExecutionContext, ProviderExecutionResult } from "@fiscal/shared";
import { GoianiaExtractedPayload } from "../extractors/consultation.extractor";

@Injectable()
export class GoianiaConsultationParser {
  parse(
    context: ProviderExecutionContext,
    extracted: GoianiaExtractedPayload
  ): ProviderExecutionResult {
    return {
      requestPayload: {
        provider: context.providerCode,
        consultationId: context.consultationId,
        municipalRegistration: context.municipalRegistration,
        correlationId: context.correlationId,
        retryCount: context.retryCount,
        mode: "real"
      },
      responsePayload: {
        provider: context.providerCode,
        municipalRegistration: extracted.registration,
        generatedAt: new Date().toISOString(),
        correlationId: context.correlationId,
        ownerName: extracted.ownerName ?? undefined,
        validityDate: extracted.validityDate ?? undefined,
        debts: extracted.debts.map((debt) => ({
          type: debt.description,
          year: debt.year,
          amount: debt.totalAmount,
          dueDate: debt.dueDate,
          description: debt.description,
          principalAmount: debt.principalAmount,
          penaltyAmount: debt.additionalAmount,
          interestAmount: 0
        }))
      },
      metadata: {
        mode: "real",
        ownerName: extracted.ownerName,
        validityDate: extracted.validityDate,
        debtsCount: extracted.debts.length
      }
    };
  }
}
