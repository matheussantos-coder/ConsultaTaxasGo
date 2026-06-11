CREATE TYPE "UserRole" AS ENUM ('ADMIN', 'OPERATOR', 'ANALYST', 'SUPPORT', 'SYSTEM');
CREATE TYPE "WorkspaceStatus" AS ENUM ('ACTIVE', 'INACTIVE');
CREATE TYPE "ProviderStatus" AS ENUM ('ACTIVE', 'INACTIVE');
CREATE TYPE "SessionStatus" AS ENUM ('ACTIVE', 'EXPIRED', 'FAILED');
CREATE TYPE "ConsultationStatus" AS ENUM ('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED');
CREATE TYPE "ExecutionEventLevel" AS ENUM ('INFO', 'WARN', 'ERROR');

CREATE TABLE "Tenant" (
  "id" TEXT NOT NULL,
  "slug" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Tenant_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Workspace" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "slug" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "status" "WorkspaceStatus" NOT NULL DEFAULT 'ACTIVE',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Workspace_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Provider" (
  "id" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "status" "ProviderStatus" NOT NULL DEFAULT 'ACTIVE',
  "configuration" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Provider_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ProviderSession" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "workspaceId" TEXT NOT NULL,
  "providerId" TEXT NOT NULL,
  "status" "SessionStatus" NOT NULL DEFAULT 'ACTIVE',
  "sessionKey" TEXT,
  "metadata" JSONB,
  "expiresAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ProviderSession_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Taxpayer" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "document" TEXT NOT NULL,
  "documentType" TEXT NOT NULL,
  "name" TEXT,
  "metadata" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Taxpayer_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Consultation" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "workspaceId" TEXT NOT NULL,
  "taxpayerId" TEXT NOT NULL,
  "providerId" TEXT NOT NULL,
  "correlationId" TEXT NOT NULL,
  "status" "ConsultationStatus" NOT NULL DEFAULT 'PENDING',
  "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completedAt" TIMESTAMP(3),
  "errorMessage" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Consultation_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "RawPayload" (
  "id" TEXT NOT NULL,
  "consultationId" TEXT NOT NULL,
  "providerCode" TEXT NOT NULL,
  "payload" JSONB NOT NULL,
  "checksum" TEXT NOT NULL,
  "capturedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "RawPayload_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "NormalizedDebt" (
  "id" TEXT NOT NULL,
  "consultationId" TEXT NOT NULL,
  "externalId" TEXT,
  "debtReference" TEXT NOT NULL,
  "principalAmount" DECIMAL(18,2) NOT NULL,
  "penaltyAmount" DECIMAL(18,2) NOT NULL,
  "interestAmount" DECIMAL(18,2) NOT NULL,
  "totalAmount" DECIMAL(18,2) NOT NULL,
  "dueDate" TIMESTAMP(3),
  "metadata" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "NormalizedDebt_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ExecutionEvent" (
  "id" TEXT NOT NULL,
  "consultationId" TEXT,
  "correlationId" TEXT NOT NULL,
  "tenantId" TEXT,
  "workspaceId" TEXT,
  "service" TEXT NOT NULL,
  "level" "ExecutionEventLevel" NOT NULL,
  "message" TEXT NOT NULL,
  "metadata" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ExecutionEvent_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Tenant_slug_key" ON "Tenant"("slug");
CREATE UNIQUE INDEX "Workspace_tenantId_slug_key" ON "Workspace"("tenantId", "slug");
CREATE UNIQUE INDEX "Provider_code_key" ON "Provider"("code");
CREATE UNIQUE INDEX "Taxpayer_tenantId_document_documentType_key" ON "Taxpayer"("tenantId", "document", "documentType");
CREATE INDEX "ProviderSession_tenantId_workspaceId_providerId_idx" ON "ProviderSession"("tenantId", "workspaceId", "providerId");
CREATE INDEX "Consultation_tenantId_workspaceId_status_idx" ON "Consultation"("tenantId", "workspaceId", "status");
CREATE INDEX "Consultation_correlationId_idx" ON "Consultation"("correlationId");
CREATE INDEX "RawPayload_consultationId_idx" ON "RawPayload"("consultationId");
CREATE INDEX "NormalizedDebt_consultationId_idx" ON "NormalizedDebt"("consultationId");
CREATE INDEX "ExecutionEvent_correlationId_idx" ON "ExecutionEvent"("correlationId");
CREATE INDEX "ExecutionEvent_consultationId_idx" ON "ExecutionEvent"("consultationId");

ALTER TABLE "Workspace" ADD CONSTRAINT "Workspace_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ProviderSession" ADD CONSTRAINT "ProviderSession_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ProviderSession" ADD CONSTRAINT "ProviderSession_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "Provider"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Taxpayer" ADD CONSTRAINT "Taxpayer_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Consultation" ADD CONSTRAINT "Consultation_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Consultation" ADD CONSTRAINT "Consultation_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Consultation" ADD CONSTRAINT "Consultation_taxpayerId_fkey" FOREIGN KEY ("taxpayerId") REFERENCES "Taxpayer"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Consultation" ADD CONSTRAINT "Consultation_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "Provider"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "RawPayload" ADD CONSTRAINT "RawPayload_consultationId_fkey" FOREIGN KEY ("consultationId") REFERENCES "Consultation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "NormalizedDebt" ADD CONSTRAINT "NormalizedDebt_consultationId_fkey" FOREIGN KEY ("consultationId") REFERENCES "Consultation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ExecutionEvent" ADD CONSTRAINT "ExecutionEvent_consultationId_fkey" FOREIGN KEY ("consultationId") REFERENCES "Consultation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
