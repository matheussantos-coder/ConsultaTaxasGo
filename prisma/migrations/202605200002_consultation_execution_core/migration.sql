CREATE TYPE "ExecutionEventType" AS ENUM (
  'CONSULTATION_CREATED',
  'JOB_ENQUEUED',
  'PROCESSING_STARTED',
  'PROVIDER_EXECUTION_STARTED',
  'PAYLOAD_PERSISTED',
  'NORMALIZATION_COMPLETED',
  'CONSULTATION_COMPLETED',
  'CONSULTATION_FAILED',
  'RETRY_SCHEDULED'
);

CREATE TYPE "PayloadType" AS ENUM ('REQUEST', 'RESPONSE');

ALTER TYPE "ConsultationStatus" RENAME VALUE 'PENDING' TO 'QUEUED';
ALTER TYPE "ConsultationStatus" RENAME VALUE 'COMPLETED' TO 'SUCCESS';
ALTER TYPE "ConsultationStatus" ADD VALUE 'PARTIAL_SUCCESS';
ALTER TYPE "ConsultationStatus" ADD VALUE 'RETRYING';
ALTER TYPE "ConsultationStatus" ADD VALUE 'TIMEOUT';
ALTER TYPE "ConsultationStatus" ADD VALUE 'BLOCKED';

ALTER TABLE "Consultation"
  ADD COLUMN "municipalRegistration" TEXT NOT NULL DEFAULT 'PENDING_REGISTRATION',
  ADD COLUMN "retryCount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "maxRetries" INTEGER NOT NULL DEFAULT 3,
  ADD COLUMN "metadata" JSONB,
  ADD COLUMN "queuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN "startedAt" TIMESTAMP(3),
  ADD COLUMN "failedAt" TIMESTAMP(3),
  ADD COLUMN "lockedAt" TIMESTAMP(3);

ALTER TABLE "Consultation"
  ALTER COLUMN "taxpayerId" DROP NOT NULL;

CREATE INDEX "Consultation_tenantId_workspaceId_providerId_municipalRegistr_idx"
  ON "Consultation"("tenantId", "workspaceId", "providerId", "municipalRegistration", "status");

ALTER TABLE "RawPayload"
  ADD COLUMN "tenantId" TEXT,
  ADD COLUMN "providerId" TEXT,
  ADD COLUMN "payloadType" "PayloadType",
  ADD COLUMN "payloadJson" JSONB,
  ADD COLUMN "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

UPDATE "RawPayload"
SET "payloadJson" = "payload",
    "payloadType" = 'RESPONSE';

UPDATE "RawPayload" rp
SET "tenantId" = c."tenantId",
    "providerId" = c."providerId"
FROM "Consultation" c
WHERE c."id" = rp."consultationId";

ALTER TABLE "RawPayload"
  ALTER COLUMN "tenantId" SET NOT NULL,
  ALTER COLUMN "providerId" SET NOT NULL,
  ALTER COLUMN "payloadType" SET NOT NULL,
  ALTER COLUMN "payloadJson" SET NOT NULL;

CREATE INDEX "RawPayload_tenantId_providerId_payloadType_idx"
  ON "RawPayload"("tenantId", "providerId", "payloadType");

ALTER TABLE "RawPayload"
  DROP COLUMN "providerCode",
  DROP COLUMN "payload",
  DROP COLUMN "capturedAt";

ALTER TABLE "NormalizedDebt"
  ADD COLUMN "debtType" TEXT NOT NULL DEFAULT 'UNKNOWN',
  ADD COLUMN "debtYear" INTEGER,
  ADD COLUMN "sourceChecksum" TEXT;

ALTER TABLE "ExecutionEvent"
  ADD COLUMN "type" "ExecutionEventType";

UPDATE "ExecutionEvent"
SET "type" = CASE
  WHEN message = 'Consultation enqueued' THEN 'JOB_ENQUEUED'::"ExecutionEventType"
  WHEN message = 'Consultation processing started' THEN 'PROCESSING_STARTED'::"ExecutionEventType"
  WHEN message = 'Consultation processing completed' THEN 'CONSULTATION_COMPLETED'::"ExecutionEventType"
  ELSE 'CONSULTATION_CREATED'::"ExecutionEventType"
END;

ALTER TABLE "ExecutionEvent"
  ALTER COLUMN "type" SET NOT NULL;
