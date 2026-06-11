CREATE TYPE "TraceType" AS ENUM (
  'PAGE_NAVIGATION',
  'XHR',
  'FETCH',
  'FORM_SUBMIT',
  'CAPTCHA',
  'DOCUMENT_DOWNLOAD',
  'REDIRECT',
  'STATIC_RESOURCE',
  'LEGACY_ASP'
);

CREATE TYPE "ReplayStatus" AS ENUM (
  'SKIPPED',
  'SUCCESS',
  'FAILED',
  'BLOCKED'
);

CREATE TYPE "CheckpointStatus" AS ENUM (
  'PENDING',
  'APPROVED',
  'RELEASED',
  'BLOCKED'
);

ALTER TYPE "ExecutionEventType" ADD VALUE IF NOT EXISTS 'NETWORK_TRACE_CAPTURED';
ALTER TYPE "ExecutionEventType" ADD VALUE IF NOT EXISTS 'PORTAL_MAPPING_UPDATED';
ALTER TYPE "ExecutionEventType" ADD VALUE IF NOT EXISTS 'SAFE_CHECKPOINT_REACHED';
ALTER TYPE "ExecutionEventType" ADD VALUE IF NOT EXISTS 'DOWNLOAD_INTERCEPTED';
ALTER TYPE "ExecutionEventType" ADD VALUE IF NOT EXISTS 'REQUEST_REPLAY_EXECUTED';
ALTER TYPE "ExecutionEventType" ADD VALUE IF NOT EXISTS 'POTENTIAL_BYPASS_DETECTED';

ALTER TYPE "EvidenceType" ADD VALUE IF NOT EXISTS 'SCREENSHOT_RECON';
ALTER TYPE "EvidenceType" ADD VALUE IF NOT EXISTS 'HTML_RECON';
ALTER TYPE "EvidenceType" ADD VALUE IF NOT EXISTS 'HAR_EXPORT';
ALTER TYPE "EvidenceType" ADD VALUE IF NOT EXISTS 'TRACE_EXPORT';

CREATE TABLE "NetworkTrace" (
  "id" TEXT NOT NULL,
  "consultationId" TEXT NOT NULL,
  "providerCode" TEXT NOT NULL,
  "traceType" "TraceType" NOT NULL,
  "requestUrl" TEXT NOT NULL,
  "requestMethod" TEXT NOT NULL,
  "requestHeaders" JSONB,
  "requestBody" JSONB,
  "responseStatus" INTEGER,
  "responseHeaders" JSONB,
  "responseBodyPreview" TEXT,
  "metadata" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "NetworkTrace_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "PortalMapping" (
  "id" TEXT NOT NULL,
  "consultationId" TEXT NOT NULL,
  "providerCode" TEXT NOT NULL,
  "routeUrl" TEXT NOT NULL,
  "pageTitle" TEXT,
  "mappingStage" TEXT NOT NULL,
  "forms" JSONB,
  "hiddenFields" JSONB,
  "cookies" JSONB,
  "scripts" JSONB,
  "metadata" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PortalMapping_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ReplayAttempt" (
  "id" TEXT NOT NULL,
  "consultationId" TEXT NOT NULL,
  "providerCode" TEXT NOT NULL,
  "traceId" TEXT,
  "requestUrl" TEXT NOT NULL,
  "requestMethod" TEXT NOT NULL,
  "requestHeaders" JSONB,
  "requestBody" JSONB,
  "responseStatus" INTEGER,
  "responseBodyPreview" TEXT,
  "status" "ReplayStatus" NOT NULL DEFAULT 'SKIPPED',
  "metadata" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ReplayAttempt_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "CheckpointState" (
  "id" TEXT NOT NULL,
  "consultationId" TEXT NOT NULL,
  "providerCode" TEXT NOT NULL,
  "checkpointKey" TEXT NOT NULL,
  "stage" TEXT NOT NULL,
  "status" "CheckpointStatus" NOT NULL DEFAULT 'PENDING',
  "payload" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  "releasedAt" TIMESTAMP(3),
  CONSTRAINT "CheckpointState_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "CheckpointState_consultationId_checkpointKey_key" ON "CheckpointState"("consultationId", "checkpointKey");
CREATE INDEX "NetworkTrace_consultationId_createdAt_idx" ON "NetworkTrace"("consultationId", "createdAt");
CREATE INDEX "NetworkTrace_providerCode_traceType_createdAt_idx" ON "NetworkTrace"("providerCode", "traceType", "createdAt");
CREATE INDEX "PortalMapping_consultationId_createdAt_idx" ON "PortalMapping"("consultationId", "createdAt");
CREATE INDEX "PortalMapping_providerCode_mappingStage_createdAt_idx" ON "PortalMapping"("providerCode", "mappingStage", "createdAt");
CREATE INDEX "ReplayAttempt_consultationId_createdAt_idx" ON "ReplayAttempt"("consultationId", "createdAt");
CREATE INDEX "ReplayAttempt_providerCode_status_createdAt_idx" ON "ReplayAttempt"("providerCode", "status", "createdAt");
CREATE INDEX "CheckpointState_consultationId_createdAt_idx" ON "CheckpointState"("consultationId", "createdAt");
CREATE INDEX "CheckpointState_providerCode_status_createdAt_idx" ON "CheckpointState"("providerCode", "status", "createdAt");

ALTER TABLE "NetworkTrace"
ADD CONSTRAINT "NetworkTrace_consultationId_fkey"
FOREIGN KEY ("consultationId") REFERENCES "Consultation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "PortalMapping"
ADD CONSTRAINT "PortalMapping_consultationId_fkey"
FOREIGN KEY ("consultationId") REFERENCES "Consultation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ReplayAttempt"
ADD CONSTRAINT "ReplayAttempt_consultationId_fkey"
FOREIGN KEY ("consultationId") REFERENCES "Consultation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "CheckpointState"
ADD CONSTRAINT "CheckpointState_consultationId_fkey"
FOREIGN KEY ("consultationId") REFERENCES "Consultation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
