CREATE TYPE "ClientStatus" AS ENUM ('ACTIVE', 'INACTIVE');
CREATE TYPE "ClientDocumentType" AS ENUM ('CPF', 'CNPJ');
CREATE TYPE "ClientContactRole" AS ENUM ('FINANCE', 'ADMIN', 'OWNER', 'OTHER');
CREATE TYPE "ClientProviderAccountStatus" AS ENUM ('ACTIVE', 'INACTIVE');
CREATE TYPE "EmailDispatchStatus" AS ENUM (
  'PENDING',
  'READY',
  'DRY_RUN',
  'SENDING',
  'ACCEPTED',
  'DELIVERED',
  'BOUNCED',
  'OPENED',
  'FAILED',
  'CANCELLED'
);
CREATE TYPE "EmailChannel" AS ENUM ('EMAIL');
CREATE TYPE "EmailAttachmentSourceType" AS ENUM (
  'CONSULTATION_EVIDENCE',
  'STORAGE_PATH',
  'GENERATED_REPORT'
);
CREATE TYPE "EmailAttachmentIntent" AS ENUM ('INLINE', 'ATTACHMENT', 'LINK_ONLY');
CREATE TYPE "EmailAttachmentStatus" AS ENUM (
  'LINKED_ONLY',
  'SKIPPED_BY_PROVIDER_LIMITATION',
  'READY',
  'SENT',
  'FAILED'
);
CREATE TYPE "EmailEventType" AS ENUM (
  'DISPATCH_CREATED',
  'RECIPIENT_RESOLVED',
  'ATTACHMENT_LINKED',
  'DRY_RUN_CREATED',
  'PROVIDER_REQUESTED',
  'PROVIDER_ACCEPTED',
  'STATUS_POLLED',
  'DELIVERED',
  'BOUNCED',
  'OPENED',
  'FAILED'
);

CREATE TABLE "Client" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "workspaceId" TEXT NOT NULL,
  "taxpayerId" TEXT,
  "name" TEXT NOT NULL,
  "document" TEXT NOT NULL,
  "documentType" "ClientDocumentType" NOT NULL,
  "status" "ClientStatus" NOT NULL DEFAULT 'ACTIVE',
  "metadata" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "Client_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ClientContact" (
  "id" TEXT NOT NULL,
  "clientId" TEXT NOT NULL,
  "email" TEXT NOT NULL,
  "name" TEXT,
  "role" "ClientContactRole" NOT NULL,
  "isPrimary" BOOLEAN NOT NULL DEFAULT false,
  "isBilling" BOOLEAN NOT NULL DEFAULT false,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "verifiedAt" TIMESTAMP(3),
  "metadata" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "ClientContact_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ClientProviderAccount" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "workspaceId" TEXT NOT NULL,
  "clientId" TEXT NOT NULL,
  "providerId" TEXT NOT NULL,
  "municipalRegistration" TEXT NOT NULL,
  "taxpayerId" TEXT,
  "externalAccountRef" TEXT,
  "status" "ClientProviderAccountStatus" NOT NULL DEFAULT 'ACTIVE',
  "metadata" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "ClientProviderAccount_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "EmailDispatch" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "workspaceId" TEXT NOT NULL,
  "clientId" TEXT NOT NULL,
  "consultationId" TEXT,
  "providerId" TEXT,
  "clientProviderAccountId" TEXT,
  "correlationId" TEXT NOT NULL,
  "channel" "EmailChannel" NOT NULL DEFAULT 'EMAIL',
  "templateKey" TEXT NOT NULL,
  "subject" TEXT NOT NULL,
  "bodyText" TEXT NOT NULL,
  "bodyHtml" TEXT,
  "fromEmail" TEXT NOT NULL,
  "toEmails" JSONB NOT NULL,
  "ccEmails" JSONB,
  "bccEmails" JSONB,
  "headers" JSONB,
  "status" "EmailDispatchStatus" NOT NULL,
  "providerName" TEXT NOT NULL,
  "providerMessageId" TEXT,
  "providerLocation" TEXT,
  "providerHttpStatus" INTEGER,
  "scheduledFor" TIMESTAMP(3),
  "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "dispatchedAt" TIMESTAMP(3),
  "acceptedAt" TIMESTAMP(3),
  "failedAt" TIMESTAMP(3),
  "lastStatusCheckAt" TIMESTAMP(3),
  "lastErrorCode" TEXT,
  "lastErrorMessage" TEXT,
  "metadata" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "EmailDispatch_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "EmailAttachment" (
  "id" TEXT NOT NULL,
  "emailDispatchId" TEXT NOT NULL,
  "consultationEvidenceId" TEXT,
  "sourceType" "EmailAttachmentSourceType" NOT NULL,
  "fileName" TEXT NOT NULL,
  "filePath" TEXT NOT NULL,
  "mimeType" TEXT NOT NULL,
  "checksum" TEXT,
  "sizeBytes" INTEGER,
  "attachIntent" "EmailAttachmentIntent" NOT NULL,
  "attachStatus" "EmailAttachmentStatus" NOT NULL,
  "providerAttachmentRef" TEXT,
  "metadata" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "EmailAttachment_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "EmailEvent" (
  "id" TEXT NOT NULL,
  "emailDispatchId" TEXT NOT NULL,
  "providerMessageId" TEXT,
  "eventType" "EmailEventType" NOT NULL,
  "eventAt" TIMESTAMP(3) NOT NULL,
  "source" TEXT NOT NULL,
  "payload" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "EmailEvent_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Client_tenantId_workspaceId_document_documentType_key"
ON "Client"("tenantId", "workspaceId", "document", "documentType");

CREATE INDEX "Client_tenantId_workspaceId_idx"
ON "Client"("tenantId", "workspaceId");

CREATE UNIQUE INDEX "ClientContact_clientId_email_key"
ON "ClientContact"("clientId", "email");

CREATE INDEX "ClientContact_clientId_isActive_idx"
ON "ClientContact"("clientId", "isActive");

CREATE UNIQUE INDEX "ClientProviderAccount_tenantId_workspaceId_providerId_municipalRegi_key"
ON "ClientProviderAccount"("tenantId", "workspaceId", "providerId", "municipalRegistration");

CREATE INDEX "ClientProviderAccount_clientId_providerId_idx"
ON "ClientProviderAccount"("clientId", "providerId");

CREATE INDEX "ClientProviderAccount_tenantId_workspaceId_idx"
ON "ClientProviderAccount"("tenantId", "workspaceId");

CREATE INDEX "EmailDispatch_tenantId_workspaceId_status_idx"
ON "EmailDispatch"("tenantId", "workspaceId", "status");

CREATE INDEX "EmailDispatch_consultationId_idx"
ON "EmailDispatch"("consultationId");

CREATE INDEX "EmailDispatch_providerMessageId_idx"
ON "EmailDispatch"("providerMessageId");

CREATE INDEX "EmailDispatch_correlationId_idx"
ON "EmailDispatch"("correlationId");

CREATE INDEX "EmailAttachment_emailDispatchId_idx"
ON "EmailAttachment"("emailDispatchId");

CREATE INDEX "EmailAttachment_consultationEvidenceId_idx"
ON "EmailAttachment"("consultationEvidenceId");

CREATE INDEX "EmailEvent_emailDispatchId_eventAt_idx"
ON "EmailEvent"("emailDispatchId", "eventAt");

CREATE INDEX "EmailEvent_providerMessageId_eventAt_idx"
ON "EmailEvent"("providerMessageId", "eventAt");

ALTER TABLE "Client"
ADD CONSTRAINT "Client_tenantId_fkey"
FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "Client"
ADD CONSTRAINT "Client_workspaceId_fkey"
FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "Client"
ADD CONSTRAINT "Client_taxpayerId_fkey"
FOREIGN KEY ("taxpayerId") REFERENCES "Taxpayer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "ClientContact"
ADD CONSTRAINT "ClientContact_clientId_fkey"
FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ClientProviderAccount"
ADD CONSTRAINT "ClientProviderAccount_tenantId_fkey"
FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ClientProviderAccount"
ADD CONSTRAINT "ClientProviderAccount_workspaceId_fkey"
FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ClientProviderAccount"
ADD CONSTRAINT "ClientProviderAccount_clientId_fkey"
FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ClientProviderAccount"
ADD CONSTRAINT "ClientProviderAccount_providerId_fkey"
FOREIGN KEY ("providerId") REFERENCES "Provider"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ClientProviderAccount"
ADD CONSTRAINT "ClientProviderAccount_taxpayerId_fkey"
FOREIGN KEY ("taxpayerId") REFERENCES "Taxpayer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "EmailDispatch"
ADD CONSTRAINT "EmailDispatch_tenantId_fkey"
FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "EmailDispatch"
ADD CONSTRAINT "EmailDispatch_workspaceId_fkey"
FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "EmailDispatch"
ADD CONSTRAINT "EmailDispatch_clientId_fkey"
FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "EmailDispatch"
ADD CONSTRAINT "EmailDispatch_consultationId_fkey"
FOREIGN KEY ("consultationId") REFERENCES "Consultation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "EmailDispatch"
ADD CONSTRAINT "EmailDispatch_providerId_fkey"
FOREIGN KEY ("providerId") REFERENCES "Provider"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "EmailDispatch"
ADD CONSTRAINT "EmailDispatch_clientProviderAccountId_fkey"
FOREIGN KEY ("clientProviderAccountId") REFERENCES "ClientProviderAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "EmailAttachment"
ADD CONSTRAINT "EmailAttachment_emailDispatchId_fkey"
FOREIGN KEY ("emailDispatchId") REFERENCES "EmailDispatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "EmailAttachment"
ADD CONSTRAINT "EmailAttachment_consultationEvidenceId_fkey"
FOREIGN KEY ("consultationEvidenceId") REFERENCES "ConsultationEvidence"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "EmailEvent"
ADD CONSTRAINT "EmailEvent_emailDispatchId_fkey"
FOREIGN KEY ("emailDispatchId") REFERENCES "EmailDispatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;
