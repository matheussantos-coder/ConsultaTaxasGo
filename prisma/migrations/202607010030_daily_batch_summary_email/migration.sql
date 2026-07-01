CREATE TYPE "DailyBatchSummaryEmailStatus" AS ENUM ('GENERATING', 'DRY_RUN', 'SENT', 'FAILED');

CREATE TABLE "DailyBatchSummaryEmail" (
    "id" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "status" "DailyBatchSummaryEmailStatus" NOT NULL DEFAULT 'GENERATING',
    "subject" TEXT NOT NULL,
    "toEmails" JSONB NOT NULL,
    "ccEmails" JSONB,
    "generatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMP(3),
    "providerName" TEXT,
    "providerMessageId" TEXT,
    "providerHttpStatus" INTEGER,
    "errorCode" TEXT,
    "errorMessage" TEXT,
    "requestedBy" TEXT,
    "automatic" BOOLEAN NOT NULL DEFAULT false,
    "deduplicationKey" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "DailyBatchSummaryEmail_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "DailyBatchSummaryEmail_batchId_createdAt_idx" ON "DailyBatchSummaryEmail"("batchId", "createdAt");
CREATE INDEX "DailyBatchSummaryEmail_tenantId_workspaceId_status_idx" ON "DailyBatchSummaryEmail"("tenantId", "workspaceId", "status");
CREATE UNIQUE INDEX "DailyBatchSummaryEmail_deduplicationKey_key" ON "DailyBatchSummaryEmail"("deduplicationKey");

ALTER TABLE "DailyBatchSummaryEmail" ADD CONSTRAINT "DailyBatchSummaryEmail_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "DailyBatchRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DailyBatchSummaryEmail" ADD CONSTRAINT "DailyBatchSummaryEmail_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DailyBatchSummaryEmail" ADD CONSTRAINT "DailyBatchSummaryEmail_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
