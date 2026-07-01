CREATE TYPE "DailyBatchRunStatus" AS ENUM (
  'SCHEDULED',
  'RUNNING',
  'COMPLETED',
  'COMPLETED_WITH_ERRORS',
  'FAILED'
);

CREATE TYPE "DailyBatchItemStatus" AS ENUM (
  'PENDING',
  'QUEUED',
  'PROCESSING',
  'SUCCESS',
  'FAILED',
  'SKIPPED',
  'TIMEOUT',
  'MANUAL_REVIEW_REQUIRED'
);

CREATE TABLE "DailyBatchRun" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "workspaceId" TEXT NOT NULL,
  "scheduledFor" TIMESTAMP(3) NOT NULL,
  "startedAt" TIMESTAMP(3),
  "finishedAt" TIMESTAMP(3),
  "status" "DailyBatchRunStatus" NOT NULL DEFAULT 'SCHEDULED',
  "provider" TEXT NOT NULL,
  "city" TEXT NOT NULL,
  "totalItems" INTEGER NOT NULL DEFAULT 0,
  "successCount" INTEGER NOT NULL DEFAULT 0,
  "failedCount" INTEGER NOT NULL DEFAULT 0,
  "timeoutCount" INTEGER NOT NULL DEFAULT 0,
  "manualReviewCount" INTEGER NOT NULL DEFAULT 0,
  "skippedCount" INTEGER NOT NULL DEFAULT 0,
  "pendingCount" INTEGER NOT NULL DEFAULT 0,
  "errorSummary" JSONB,
  "metadata" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "DailyBatchRun_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "DailyBatchItem" (
  "id" TEXT NOT NULL,
  "batchId" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "workspaceId" TEXT NOT NULL,
  "clientId" TEXT NOT NULL,
  "providerId" TEXT NOT NULL,
  "clientProviderAccountId" TEXT,
  "consultationId" TEXT,
  "provider" TEXT NOT NULL,
  "city" TEXT,
  "status" "DailyBatchItemStatus" NOT NULL DEFAULT 'PENDING',
  "errorCode" TEXT,
  "errorMessage" TEXT,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "startedAt" TIMESTAMP(3),
  "finishedAt" TIMESTAMP(3),
  "manualReviewRequired" BOOLEAN NOT NULL DEFAULT false,
  "metadata" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "DailyBatchItem_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "DailyBatchRun_tenantId_workspaceId_status_idx"
ON "DailyBatchRun"("tenantId", "workspaceId", "status");

CREATE INDEX "DailyBatchRun_scheduledFor_idx"
ON "DailyBatchRun"("scheduledFor");

CREATE UNIQUE INDEX "DailyBatchRun_tenantId_workspaceId_scheduledFor_key"
ON "DailyBatchRun"("tenantId", "workspaceId", "scheduledFor");

CREATE INDEX "DailyBatchItem_batchId_status_idx"
ON "DailyBatchItem"("batchId", "status");

CREATE INDEX "DailyBatchItem_tenantId_workspaceId_status_idx"
ON "DailyBatchItem"("tenantId", "workspaceId", "status");

CREATE INDEX "DailyBatchItem_consultationId_idx"
ON "DailyBatchItem"("consultationId");

CREATE UNIQUE INDEX "DailyBatchItem_batchId_clientId_provider_key"
ON "DailyBatchItem"("batchId", "clientId", "provider");

ALTER TABLE "DailyBatchRun"
ADD CONSTRAINT "DailyBatchRun_tenantId_fkey"
FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "DailyBatchRun"
ADD CONSTRAINT "DailyBatchRun_workspaceId_fkey"
FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "DailyBatchItem"
ADD CONSTRAINT "DailyBatchItem_batchId_fkey"
FOREIGN KEY ("batchId") REFERENCES "DailyBatchRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "DailyBatchItem"
ADD CONSTRAINT "DailyBatchItem_tenantId_fkey"
FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "DailyBatchItem"
ADD CONSTRAINT "DailyBatchItem_workspaceId_fkey"
FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "DailyBatchItem"
ADD CONSTRAINT "DailyBatchItem_clientId_fkey"
FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "DailyBatchItem"
ADD CONSTRAINT "DailyBatchItem_providerId_fkey"
FOREIGN KEY ("providerId") REFERENCES "Provider"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "DailyBatchItem"
ADD CONSTRAINT "DailyBatchItem_clientProviderAccountId_fkey"
FOREIGN KEY ("clientProviderAccountId") REFERENCES "ClientProviderAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "DailyBatchItem"
ADD CONSTRAINT "DailyBatchItem_consultationId_fkey"
FOREIGN KEY ("consultationId") REFERENCES "Consultation"("id") ON DELETE SET NULL ON UPDATE CASCADE;
