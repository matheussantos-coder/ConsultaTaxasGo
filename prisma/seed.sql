INSERT INTO "Tenant" (id, slug, name, "createdAt", "updatedAt")
VALUES ('11111111-1111-1111-1111-111111111111', 'foundation-tenant', 'Foundation Tenant', NOW(), NOW())
ON CONFLICT (slug) DO NOTHING;

INSERT INTO "Workspace" (id, "tenantId", slug, name, status, "createdAt", "updatedAt")
VALUES ('22222222-2222-2222-2222-222222222222', '11111111-1111-1111-1111-111111111111', 'core-platform', 'Core Platform', 'ACTIVE', NOW(), NOW())
ON CONFLICT ("tenantId", slug) DO NOTHING;

INSERT INTO "Provider" (id, code, name, status, "createdAt", "updatedAt")
VALUES ('33333333-3333-3333-3333-333333333333', 'goiania', 'Goiania Placeholder', 'ACTIVE', NOW(), NOW())
ON CONFLICT (code) DO NOTHING;

INSERT INTO "Provider" (id, code, name, status, configuration, "createdAt", "updatedAt")
VALUES (
  '33333333-3333-3333-3333-333333333334',
  'aparecida',
  'Aparecida de Goiania',
  'ACTIVE',
  '{"supportsDebtSearch": true, "supportsGuideGeneration": true, "guideGenerationMode": "browser-assisted", "supportsPix": true, "supportsPdfDownload": true}'::jsonb,
  NOW(),
  NOW()
)
ON CONFLICT (code) DO NOTHING;

INSERT INTO "Taxpayer" (id, "tenantId", document, "documentType", name, "createdAt", "updatedAt")
VALUES ('44444444-4444-4444-4444-444444444444', '11111111-1111-1111-1111-111111111111', '00000000000191', 'CNPJ', 'Empresa Foundation', NOW(), NOW())
ON CONFLICT ("tenantId", document, "documentType") DO NOTHING;
