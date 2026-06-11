-- Expand execution events for real provider browser lifecycle
ALTER TYPE "ExecutionEventType" ADD VALUE IF NOT EXISTS 'BROWSER_STARTED';
ALTER TYPE "ExecutionEventType" ADD VALUE IF NOT EXISTS 'SESSION_REUSED';
ALTER TYPE "ExecutionEventType" ADD VALUE IF NOT EXISTS 'SESSION_CREATED';
ALTER TYPE "ExecutionEventType" ADD VALUE IF NOT EXISTS 'CAPTCHA_DETECTED';
ALTER TYPE "ExecutionEventType" ADD VALUE IF NOT EXISTS 'SCREENSHOT_CAPTURED';
ALTER TYPE "ExecutionEventType" ADD VALUE IF NOT EXISTS 'HTML_CAPTURED';
ALTER TYPE "ExecutionEventType" ADD VALUE IF NOT EXISTS 'SELECTOR_FAILURE';
ALTER TYPE "ExecutionEventType" ADD VALUE IF NOT EXISTS 'PARSER_FAILURE';
ALTER TYPE "ExecutionEventType" ADD VALUE IF NOT EXISTS 'PORTAL_UNAVAILABLE';

ALTER TYPE "SessionStatus" ADD VALUE IF NOT EXISTS 'INVALIDATED';

CREATE TYPE "EvidenceType" AS ENUM (
  'SCREENSHOT_ERROR',
  'SCREENSHOT_TIMEOUT',
  'SCREENSHOT_CAPTCHA',
  'SCREENSHOT_BLOCKED',
  'SCREENSHOT_SUCCESS',
  'HTML_TIMEOUT',
  'HTML_CAPTCHA',
  'HTML_BLOCKED',
  'HTML_PARSER_FAILURE',
  'RAW_CAPTURE'
);

ALTER TABLE "ProviderSession"
ADD COLUMN "lastUsedAt" TIMESTAMP(3),
ADD COLUMN "invalidatedAt" TIMESTAMP(3);

CREATE TABLE "ConsultationEvidence" (
  "id" TEXT NOT NULL,
  "consultationId" TEXT NOT NULL,
  "providerCode" TEXT NOT NULL,
  "evidenceType" "EvidenceType" NOT NULL,
  "filePath" TEXT NOT NULL,
  "checksum" TEXT NOT NULL,
  "mimeType" TEXT NOT NULL,
  "metadata" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "ConsultationEvidence_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ConsultationEvidence_consultationId_evidenceType_idx"
ON "ConsultationEvidence"("consultationId", "evidenceType");

CREATE INDEX "ConsultationEvidence_providerCode_createdAt_idx"
ON "ConsultationEvidence"("providerCode", "createdAt");

ALTER TABLE "ConsultationEvidence"
ADD CONSTRAINT "ConsultationEvidence_consultationId_fkey"
FOREIGN KEY ("consultationId") REFERENCES "Consultation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
