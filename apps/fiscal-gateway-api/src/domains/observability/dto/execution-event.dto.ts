import { ExecutionEventTypeValue } from "@fiscal/shared";

export class ExecutionEventDto {
  id!: string;
  type!: ExecutionEventTypeValue;
  event!: string;
  level!: "INFO" | "WARN" | "ERROR";
  message!: string;
  createdAt!: string;
  metadata!: Record<string, unknown> | null;
}
