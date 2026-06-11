export declare const CONSULTATION_QUEUE = "consultations";
export declare const CORRELATION_ID_HEADER = "x-correlation-id";
export declare const USER_ROLES: {
    readonly ADMIN: "ADMIN";
    readonly OPERATOR: "OPERATOR";
    readonly ANALYST: "ANALYST";
    readonly SUPPORT: "SUPPORT";
    readonly SYSTEM: "SYSTEM";
};
export type UserRole = (typeof USER_ROLES)[keyof typeof USER_ROLES];
