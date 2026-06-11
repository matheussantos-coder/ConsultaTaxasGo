CREATE TYPE "PdfInterceptionStatus" AS ENUM (
  'INTERCEPTED',
  'BLOCKED',
  'SAVED'
);

CREATE TYPE "ResponseDiffStatus" AS ENUM (
  'DIFFERENT',
  'EQUIVALENT',
  'INCONCLUSIVE'
);

CREATE TYPE "ProtocolStepKind" AS ENUM (
  'LANDING',
  'DUE_DATE_SERVICE',
  'CONSULTATION_SUBMIT',
  'DEBTS_SCREEN',
  'EMISSION',
  'PDF'
);

ALTER TYPE "ExecutionEventType" ADD VALUE IF NOT EXISTS 'DUE_DATE_SELECTED';
ALTER TYPE "ExecutionEventType" ADD VALUE IF NOT EXISTS 'DUE_DATE_FALLBACK_ACTIVATED';
ALTER TYPE "ExecutionEventType" ADD VALUE IF NOT EXISTS 'PDF_INTERCEPTED';
ALTER TYPE "ExecutionEventType" ADD VALUE IF NOT EXISTS 'RESPONSE_DIFF_CAPTURED';
ALTER TYPE "ExecutionEventType" ADD VALUE IF NOT EXISTS 'PROTOCOL_STEP_CAPTURED';

ALTER TYPE "EvidenceType" ADD VALUE IF NOT EXISTS 'PDF_PREVIEW';

CREATE TABLE "PdfInterception" (
  "id" TEXT NOT NULL,
  "consultationId" TEXT NOT NULL,
  "providerCode" TEXT NOT NULL,
  "requestUrl" TEXT NOT NULL,
  "requestMethod" TEXT NOT NULL,
  "responseStatus" INTEGER,
  "contentType" TEXT,
  "contentLength" INTEGER,
  "fileName" TEXT,
  "finalUrl" TEXT,
  "status" "PdfInterceptionStatus" NOT NULL DEFAULT 'INTERCEPTED',
  "requestHeaders" JSONB,
  "responseHeaders" JSONB,
  "requestBody" JSONB,
  "metadata" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PdfInterception_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ResponseDiff" (
  "id" TEXT NOT NULL,
  "consultationId" TEXT NOT NULL,
  "providerCode" TEXT NOT NULL,
  "diffKey" TEXT NOT NULL,
  "leftSource" TEXT NOT NULL,
  "rightSource" TEXT NOT NULL,
  "status" "ResponseDiffStatus" NOT NULL DEFAULT 'INCONCLUSIVE',
  "summary" TEXT,
  "diffJson" JSONB,
  "metadata" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ResponseDiff_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ProtocolStep" (
  "id" TEXT NOT NULL,
  "consultationId" TEXT NOT NULL,
  "providerCode" TEXT NOT NULL,
  "stepKey" TEXT NOT NULL,
  "stepKind" "ProtocolStepKind" NOT NULL,
  "sequence" INTEGER NOT NULL,
  "requestUrl" TEXT,
  "requestMethod" TEXT,
  "requestHeaders" JSONB,
  "requestBody" JSONB,
  "responseStatus" INTEGER,
  "responseHeaders" JSONB,
  "responseBodyPreview" TEXT,
  "cookies" JSONB,
  "metadata" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ProtocolStep_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ReplayResult" (
  "id" TEXT NOT NULL,
  "consultationId" TEXT NOT NULL,
  "providerCode" TEXT NOT NULL,
  "replayAttemptId" TEXT,
  "requestUrl" TEXT NOT NULL,
  "requestMethod" TEXT NOT NULL,
  "requestHeaders" JSONB,
  "requestBody" JSONB,
  "responseStatus" INTEGER,
  "responseHeaders" JSONB,
  "responseBodyPreview" TEXT,
  "durationMs" INTEGER,
  "status" "ReplayStatus" NOT NULL DEFAULT 'SKIPPED',
  "metadata" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ReplayResult_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "PdfInterception_consultationId_createdAt_idx" ON "PdfInterception"("consultationId", "createdAt");
CREATE INDEX "PdfInterception_providerCode_status_createdAt_idx" ON "PdfInterception"("providerCode", "status", "createdAt");
CREATE INDEX "ResponseDiff_consultationId_createdAt_idx" ON "ResponseDiff"("consultationId", "createdAt");
CREATE INDEX "ResponseDiff_providerCode_status_createdAt_idx" ON "ResponseDiff"("providerCode", "status", "createdAt");
CREATE INDEX "ProtocolStep_consultationId_sequence_idx" ON "ProtocolStep"("consultationId", "sequence");
CREATE INDEX "ProtocolStep_providerCode_stepKind_createdAt_idx" ON "ProtocolStep"("providerCode", "stepKind", "createdAt");
CREATE INDEX "ReplayResult_consultationId_createdAt_idx" ON "ReplayResult"("consultationId", "createdAt");
CREATE INDEX "ReplayResult_providerCode_status_createdAt_idx" ON "ReplayResult"("providerCode", "status", "createdAt");

ALTER TABLE "PdfInterception"
ADD CONSTRAINT "PdfInterception_consultationId_fkey"
FOREIGN KEY ("consultationId") REFERENCES "Consultation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ResponseDiff"
ADD CONSTRAINT "ResponseDiff_consultationId_fkey"
FOREIGN KEY ("consultationId") REFERENCES "Consultation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ProtocolStep"
ADD CONSTRAINT "ProtocolStep_consultationId_fkey"
FOREIGN KEY ("consultationId") REFERENCES "Consultation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ReplayResult"
ADD CONSTRAINT "ReplayResult_consultationId_fkey"
FOREIGN KEY ("consultationId") REFERENCES "Consultation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
