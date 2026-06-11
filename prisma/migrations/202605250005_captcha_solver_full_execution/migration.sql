ALTER TYPE "ExecutionEventType" ADD VALUE IF NOT EXISTS 'CAPTCHA_SOLVER_STARTED';
ALTER TYPE "ExecutionEventType" ADD VALUE IF NOT EXISTS 'CAPTCHA_SITEKEY_DETECTED';
ALTER TYPE "ExecutionEventType" ADD VALUE IF NOT EXISTS 'CAPTCHA_TOKEN_REQUESTED';
ALTER TYPE "ExecutionEventType" ADD VALUE IF NOT EXISTS 'CAPTCHA_TOKEN_RECEIVED';
ALTER TYPE "ExecutionEventType" ADD VALUE IF NOT EXISTS 'CAPTCHA_TOKEN_INJECTED';
ALTER TYPE "ExecutionEventType" ADD VALUE IF NOT EXISTS 'CAPTCHA_SOLVER_FAILED';
ALTER TYPE "ExecutionEventType" ADD VALUE IF NOT EXISTS 'CAPTCHA_SOLVER_TIMEOUT';
ALTER TYPE "ExecutionEventType" ADD VALUE IF NOT EXISTS 'CAPTCHA_VALIDATION_SUCCEEDED';
ALTER TYPE "ExecutionEventType" ADD VALUE IF NOT EXISTS 'CAPTCHA_VALIDATION_FAILED';

ALTER TYPE "EvidenceType" ADD VALUE IF NOT EXISTS 'SCREENSHOT_AFTER_CAPTCHA';
ALTER TYPE "EvidenceType" ADD VALUE IF NOT EXISTS 'SCREENSHOT_DEBTS_PAGE';
ALTER TYPE "EvidenceType" ADD VALUE IF NOT EXISTS 'SCREENSHOT_PDF';
ALTER TYPE "EvidenceType" ADD VALUE IF NOT EXISTS 'HTML_DEBTS_PAGE';
ALTER TYPE "EvidenceType" ADD VALUE IF NOT EXISTS 'HTML_EMISSION_PAGE';
ALTER TYPE "EvidenceType" ADD VALUE IF NOT EXISTS 'PDF_CAPTURED';

CREATE TABLE IF NOT EXISTS "CaptchaSolverAttempt" (
  "id" TEXT NOT NULL,
  "consultationId" TEXT NOT NULL,
  "providerId" TEXT NOT NULL,
  "siteKey" TEXT NOT NULL,
  "solverProvider" TEXT NOT NULL,
  "requestId" TEXT,
  "captchaType" TEXT NOT NULL,
  "tokenReceived" BOOLEAN NOT NULL DEFAULT false,
  "success" BOOLEAN NOT NULL DEFAULT false,
  "failureReason" TEXT,
  "latencyMs" INTEGER,
  "cost" DECIMAL(10,5),
  "metadata" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CaptchaSolverAttempt_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "CaptchaSolverAttempt_consultationId_createdAt_idx"
  ON "CaptchaSolverAttempt"("consultationId", "createdAt");
CREATE INDEX IF NOT EXISTS "CaptchaSolverAttempt_providerId_success_createdAt_idx"
  ON "CaptchaSolverAttempt"("providerId", "success", "createdAt");
CREATE INDEX IF NOT EXISTS "CaptchaSolverAttempt_requestId_idx"
  ON "CaptchaSolverAttempt"("requestId");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'CaptchaSolverAttempt_consultationId_fkey'
  ) THEN
    ALTER TABLE "CaptchaSolverAttempt"
      ADD CONSTRAINT "CaptchaSolverAttempt_consultationId_fkey"
      FOREIGN KEY ("consultationId") REFERENCES "Consultation"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
