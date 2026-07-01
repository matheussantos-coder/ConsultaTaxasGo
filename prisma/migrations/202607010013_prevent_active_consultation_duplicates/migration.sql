CREATE UNIQUE INDEX IF NOT EXISTS "Consultation_active_registration_provider_workspace_key"
ON "Consultation" ("tenantId", "workspaceId", "providerId", "municipalRegistration")
WHERE "status" IN ('QUEUED', 'PROCESSING', 'WAITING_FOR_MANUAL_CAPTCHA', 'RETRYING');
