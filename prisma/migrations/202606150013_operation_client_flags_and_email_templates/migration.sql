ALTER TABLE "Client"
ADD COLUMN "source" TEXT,
ADD COLUMN "importSource" TEXT,
ADD COLUMN "isTest" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "processingBlocked" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "processingBlockedReason" TEXT;

CREATE INDEX "Client_tenantId_workspaceId_isTest_processingBlocked_status_idx"
ON "Client"("tenantId", "workspaceId", "isTest", "processingBlocked", "status");

CREATE TABLE "EmailTemplate" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "workspaceId" TEXT NOT NULL,
  "key" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "subject" TEXT NOT NULL,
  "greeting" TEXT,
  "body" TEXT NOT NULL,
  "signature" TEXT,
  "variables" JSONB,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "metadata" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "EmailTemplate_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "EmailTemplate_tenantId_workspaceId_key_key"
ON "EmailTemplate"("tenantId", "workspaceId", "key");

CREATE INDEX "EmailTemplate_tenantId_workspaceId_isActive_idx"
ON "EmailTemplate"("tenantId", "workspaceId", "isActive");

ALTER TABLE "EmailTemplate"
ADD CONSTRAINT "EmailTemplate_tenantId_fkey"
FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "EmailTemplate"
ADD CONSTRAINT "EmailTemplate_workspaceId_fkey"
FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
