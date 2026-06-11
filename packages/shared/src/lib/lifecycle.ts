import {
  CONSULTATION_STATUSES,
  ConsultationStatusValue,
  CONSULTATION_TERMINAL_STATUSES
} from "./constants";

const allowedTransitions: Record<ConsultationStatusValue, ConsultationStatusValue[]> = {
  QUEUED: ["PROCESSING", "BLOCKED", "FAILED", "TIMEOUT", "RETRYING"],
  PROCESSING: ["WAITING_FOR_MANUAL_CAPTCHA", "SUCCESS", "PARTIAL_SUCCESS", "FAILED", "RETRYING", "TIMEOUT", "BLOCKED"],
  WAITING_FOR_MANUAL_CAPTCHA: ["PROCESSING", "SUCCESS", "PARTIAL_SUCCESS", "FAILED", "RETRYING", "TIMEOUT", "BLOCKED"],
  SUCCESS: [],
  PARTIAL_SUCCESS: [],
  FAILED: [],
  RETRYING: ["PROCESSING", "FAILED", "TIMEOUT", "BLOCKED", "QUEUED"],
  TIMEOUT: [],
  BLOCKED: []
};

export function canTransitionConsultationStatus(
  current: ConsultationStatusValue,
  next: ConsultationStatusValue
) {
  return allowedTransitions[current]?.includes(next) ?? false;
}

export function assertConsultationStatusTransition(
  current: ConsultationStatusValue,
  next: ConsultationStatusValue
) {
  if (current === next) {
    return;
  }

  if (!canTransitionConsultationStatus(current, next)) {
    throw new Error(`Invalid consultation status transition: ${current} -> ${next}`);
  }
}

export function isConsultationTerminalStatus(status: ConsultationStatusValue) {
  return CONSULTATION_TERMINAL_STATUSES.has(status);
}

export function isConsultationActiveStatus(status: ConsultationStatusValue) {
  return !isConsultationTerminalStatus(status);
}

export function nextRetryStatus(retryCount: number, maxRetries: number): ConsultationStatusValue {
  return retryCount < maxRetries
    ? CONSULTATION_STATUSES.RETRYING
    : CONSULTATION_STATUSES.FAILED;
}
