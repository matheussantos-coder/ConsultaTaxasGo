import { BadRequestException } from "@nestjs/common";
import {
  isClientMarkedAsTest,
  isTestClientProcessingAllowed,
  normalizeOperationalEmail,
  normalizeOperationalPhone,
  normalizeOperationalText,
  readClientTestSignals
} from "@fiscal/shared";

type ClientOperationalFields = {
  id: string;
  name: string;
  status: string;
  source?: string | null;
  importSource?: string | null;
  isTest?: boolean | null;
  processingBlocked?: boolean | null;
  processingBlockedReason?: string | null;
};

export function assertClientOperationalEligibility(
  client: ClientOperationalFields,
  options?: {
    allowTestClientProcessing?: boolean;
    action?: string;
  }
) {
  if (client.status !== "ACTIVE") {
    throw new BadRequestException("CLIENT_INACTIVE");
  }

  if (client.processingBlocked) {
    throw new BadRequestException(client.processingBlockedReason?.trim() || "CLIENT_PROCESSING_BLOCKED");
  }

  const allowTest = options?.allowTestClientProcessing ?? isTestClientProcessingAllowed();
  if (client.isTest && !allowTest) {
    throw new BadRequestException(`CLIENT_TEST_BLOCKED${options?.action ? `:${options.action}` : ""}`);
  }
}

export function normalizeEmail(value: string | null | undefined) {
  return normalizeOperationalEmail(value);
}

export function normalizePhone(value: string | null | undefined) {
  return normalizeOperationalPhone(value);
}

export function normalizeText(value: string | null | undefined) {
  return normalizeOperationalText(value);
}

export { isClientMarkedAsTest, isTestClientProcessingAllowed, readClientTestSignals };
