import { UserRole } from "./constants";
export interface JwtPrincipal {
    sub: string;
    email: string;
    tenantId: string;
    workspaceId: string;
    roles: UserRole[];
}
export interface ConsultationJobPayload {
    consultationId: string;
    tenantId: string;
    workspaceId: string;
    taxpayerId: string;
    providerCode: string;
    correlationId: string;
}
export interface ProviderExecutionResult {
    rawPayload: Record<string, unknown>;
    normalizedDebts: Array<{
        debtReference: string;
        principalAmount: number;
        penaltyAmount: number;
        interestAmount: number;
        totalAmount: number;
    }>;
}
export interface ProviderExecutionInput {
    consultationId: string;
    tenantId: string;
    workspaceId: string;
    taxpayerId: string;
    correlationId: string;
}
export interface WorkerProviderAdapter {
    code: string;
    executeConsultation(input: ProviderExecutionInput): Promise<ProviderExecutionResult>;
}
