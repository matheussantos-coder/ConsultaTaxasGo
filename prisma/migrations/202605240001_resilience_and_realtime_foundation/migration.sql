ALTER TYPE "ExecutionEventType" ADD VALUE IF NOT EXISTS 'LOCK_ACQUIRED';
ALTER TYPE "ExecutionEventType" ADD VALUE IF NOT EXISTS 'LOCK_RELEASED';
ALTER TYPE "ExecutionEventType" ADD VALUE IF NOT EXISTS 'RETRY_STARTED';
ALTER TYPE "ExecutionEventType" ADD VALUE IF NOT EXISTS 'DLQ_MOVED';
ALTER TYPE "ExecutionEventType" ADD VALUE IF NOT EXISTS 'STALE_RECOVERED';
ALTER TYPE "ExecutionEventType" ADD VALUE IF NOT EXISTS 'CONSULTATION_TIMEOUT';
ALTER TYPE "ExecutionEventType" ADD VALUE IF NOT EXISTS 'REALTIME_CONNECTED';
ALTER TYPE "ExecutionEventType" ADD VALUE IF NOT EXISTS 'REALTIME_DISCONNECTED';

ALTER TABLE "Consultation"
  ADD COLUMN "lockToken" TEXT,
  ADD COLUMN "lockExpiresAt" TIMESTAMP(3),
  ADD COLUMN "assignedWorkerId" TEXT,
  ADD COLUMN "lastHeartbeatAt" TIMESTAMP(3),
  ADD COLUMN "timeoutAt" TIMESTAMP(3),
  ADD COLUMN "dlqMovedAt" TIMESTAMP(3),
  ADD COLUMN "dlqReason" TEXT;

CREATE INDEX "Consultation_status_lockExpiresAt_idx"
  ON "Consultation"("status", "lockExpiresAt");

CREATE INDEX "Consultation_assignedWorkerId_idx"
  ON "Consultation"("assignedWorkerId");

CREATE TABLE "WorkerHeartbeat" (
  "id" TEXT NOT NULL,
  "workerId" TEXT NOT NULL,
  "service" TEXT NOT NULL,
  "lastSeenAt" TIMESTAMP(3) NOT NULL,
  "metadata" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "WorkerHeartbeat_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "WorkerHeartbeat_workerId_key" ON "WorkerHeartbeat"("workerId");
CREATE INDEX "WorkerHeartbeat_lastSeenAt_idx" ON "WorkerHeartbeat"("lastSeenAt");
