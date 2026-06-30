const test = require("node:test");
const assert = require("node:assert/strict");
require("reflect-metadata/Reflect.js");
require("ts-node").register({
  transpileOnly: true,
  compilerOptions: {
    module: "commonjs",
    moduleResolution: "node"
  }
});

const { BadRequestException } = require("../../apps/fiscal-gateway-api/node_modules/@nestjs/common");
const { OperationService } = require("../../apps/fiscal-gateway-api/src/modules/operation/operation.service.ts");
const { EmailTemplateService } = require("../../apps/fiscal-gateway-api/src/modules/email/email-template.service.ts");

function createOperationPrisma(clients = []) {
  const updates = [];
  return {
    updates,
    client: {
      count: async () => 0,
      findMany: async () => clients,
      findFirst: async ({ where }) => clients.find((client) => client.id === where.id) ?? null,
      update: async ({ where, data }) => {
        const current = clients.find((client) => client.id === where.id);
        const next = { ...current, ...data };
        updates.push(next);
        return next;
      }
    },
    provider: {
      count: async () => 2,
      findMany: async () => [{ id: "provider-go", code: "goiania", name: "Goiania", status: "ACTIVE" }],
      findFirst: async ({ where }) => ({ id: `provider-${where.code}`, code: where.code, name: where.code, status: "ACTIVE" })
    },
    consultation: {
      count: async () => 0,
      findFirst: async () => null,
      findMany: async () => []
    },
    emailDispatch: {
      count: async () => 0
    },
    clientContact: {
      create: async ({ data }) => ({ id: "contact-1", ...data }),
      findFirst: async () => null,
      update: async ({ data }) => ({ id: "contact-1", ...data })
    },
    clientProviderAccount: {
      findMany: async () => [],
      findFirst: async ({ where }) => {
        if (where.clientId) {
          return {
            id: "account-1",
            tenantId: "tenant-1",
            workspaceId: "workspace-1",
            clientId: where.clientId,
            providerId: "provider-go",
            municipalRegistration: "12345",
            status: "ACTIVE"
          };
        }
        return null;
      },
      create: async ({ data }) => ({ id: "account-1", ...data }),
      update: async ({ data }) => ({ id: "account-1", ...data })
    },
    executionEvent: {
      findMany: async () => []
    },
    $transaction: async (callback) => callback({
      client: { create: async ({ data }) => ({ id: "client-1", ...data }) },
      clientContact: { create: async ({ data }) => ({ id: "contact-1", ...data }) },
      clientProviderAccount: { create: async ({ data }) => ({ id: "account-1", ...data }) }
    })
  };
}

function baseClient(overrides = {}) {
  return {
    id: overrides.id ?? "client-1",
    tenantId: "tenant-1",
    workspaceId: "workspace-1",
    taxpayerId: null,
    name: overrides.name ?? "Empresa Real",
    document: overrides.document ?? "12345678000190",
    documentType: overrides.documentType ?? "CNPJ",
    status: overrides.status ?? "ACTIVE",
    source: overrides.source ?? "manual",
    importSource: overrides.importSource ?? null,
    isTest: overrides.isTest ?? false,
    processingBlocked: overrides.processingBlocked ?? false,
    processingBlockedReason: overrides.processingBlockedReason ?? null,
    metadata: overrides.metadata ?? {
      phone: overrides.phone ?? "62999990000",
      primaryEmail: overrides.primaryEmail ?? "financeiro@empresa.com",
      receivesTaxEmails: true
    },
    contacts: overrides.contacts ?? [
      {
        id: `contact-${overrides.id ?? "1"}`,
        email: overrides.contactEmail ?? overrides.primaryEmail ?? "financeiro@empresa.com",
        name: "Financeiro",
        role: "FINANCE",
        isPrimary: true,
        isBilling: true,
        isActive: true,
        metadata: { receivesTaxEmails: true },
        createdAt: new Date("2026-06-15T10:00:00.000Z")
      }
    ],
    providerAccounts: overrides.providerAccounts ?? [
      {
        id: `account-${overrides.id ?? "1"}`,
        tenantId: "tenant-1",
        workspaceId: "workspace-1",
        clientId: overrides.id ?? "client-1",
        providerId: "provider-go",
        municipalRegistration: overrides.registration ?? "12345",
        status: "ACTIVE",
        metadata: null,
        provider: { id: "provider-go", code: overrides.providerCode ?? "goiania", name: "Goiania" },
        createdAt: new Date("2026-06-15T10:00:00.000Z")
      }
    ],
    createdAt: overrides.createdAt ?? new Date("2026-06-15T10:00:00.000Z"),
    updatedAt: new Date("2026-06-15T10:00:00.000Z")
  };
}

test("OperationService detecta grupo real + teste/API por e-mail e provider", async () => {
  const prisma = createOperationPrisma([
    baseClient({ id: "real-1", name: "Empresa Real", primaryEmail: "financeiro@empresa.com", registration: "12345" }),
    baseClient({
      id: "test-1",
      name: "Empresa Real API",
      source: "api_test",
      isTest: true,
      primaryEmail: "financeiro@empresa.com",
      registration: "12345",
      document: "99888777000166"
    })
  ]);
  const service = new OperationService(prisma, { create: async () => ({ id: "consultation-1" }) });

  const result = await service.listDuplicateClients({ tenantId: "tenant-1", workspaceId: "workspace-1" });

  assert.equal(result.totalGroups, 1);
  assert.equal(result.groups[0].category, "real-plus-test-api");
  assert.equal(result.groups[0].recommendedPrimaryClientId, "real-1");
  assert.deepEqual(result.groups[0].testCandidateClientIds, ["test-1"]);
  assert.equal(result.groups[0].reasons.includes("same-contact-email"), true);
  assert.equal(result.groups[0].reasons.includes("same-provider-registration"), true);
});

test("OperationService bloqueia clientes teste/API identificados na auditoria", async () => {
  const prisma = createOperationPrisma([
    baseClient({ id: "test-1", name: "Sandbox Cliente", source: "api_test", isTest: true })
  ]);
  const service = new OperationService(prisma, { create: async () => ({ id: "consultation-1" }) });

  const result = await service.blockDuplicateTestClients(
    ["test-1"],
    { tenantId: "tenant-1", workspaceId: "workspace-1" },
    { markAsTest: true, reason: "Duplicidade com cliente real" }
  );

  assert.equal(result.updatedCount, 1);
  assert.equal(prisma.updates[0].processingBlocked, true);
  assert.equal(prisma.updates[0].processingBlockedReason, "Duplicidade com cliente real");
  assert.equal(prisma.updates[0].isTest, true);
});

test("OperationService summary ignora clientes bloqueados e teste no total operacional", async () => {
  const prisma = createOperationPrisma([
    baseClient({ id: "go-1", providerCode: "goiania" }),
    baseClient({ id: "ap-1", providerCode: "aparecida", registration: "8888", primaryEmail: "ap@empresa.com", phone: "62988887777" }),
    baseClient({
      id: "both-1",
      registration: "9999",
      primaryEmail: "both@empresa.com",
      phone: "62977776666",
      providerAccounts: [
        {
          id: "account-both-go",
          tenantId: "tenant-1",
          workspaceId: "workspace-1",
          clientId: "both-1",
          providerId: "provider-go",
          municipalRegistration: "9999",
          status: "ACTIVE",
          metadata: null,
          provider: { id: "provider-go", code: "goiania", name: "Goiania" },
          createdAt: new Date("2026-06-15T10:00:00.000Z")
        },
        {
          id: "account-both-ap",
          tenantId: "tenant-1",
          workspaceId: "workspace-1",
          clientId: "both-1",
          providerId: "provider-ap",
          municipalRegistration: "99990000191",
          status: "ACTIVE",
          metadata: null,
          provider: { id: "provider-ap", code: "aparecida", name: "Aparecida" },
          createdAt: new Date("2026-06-15T10:00:00.000Z")
        }
      ]
    }),
    baseClient({ id: "blocked-1", processingBlocked: true, providerCode: "goiania", registration: "4444", primaryEmail: "blocked@empresa.com", phone: "62911112222" }),
    baseClient({ id: "test-1", isTest: true, providerCode: "aparecida", registration: "5555", primaryEmail: "test@empresa.com", phone: "62933334444" })
  ]);
  const service = new OperationService(prisma, { create: async () => ({ id: "consultation-1" }) });

  const summary = await service.getClientSummary({ tenantId: "tenant-1", workspaceId: "workspace-1" });

  assert.equal(summary.total, 3);
  assert.equal(summary.totalOperational, 3);
  assert.equal(summary.byProviderAccount.GOIANIA, 2);
  assert.equal(summary.byProviderAccount.APARECIDA_DE_GOIANIA, 2);
  assert.equal(summary.exclusive.onlyGoiania, 1);
  assert.equal(summary.exclusive.onlyAparecida, 1);
  assert.equal(summary.exclusive.bothGoianiaAndAparecida, 1);
  assert.equal(summary.exclusive.withoutTargetProviderAccount, 0);
  assert.equal(summary.blocked, 1);
  assert.equal(summary.test, 1);
});

test("OperationService bloqueia cliente teste em processamento manual e libera com flag explicita", async () => {
  const previous = process.env.ALLOW_TEST_CLIENT_PROCESSING;
  process.env.ALLOW_TEST_CLIENT_PROCESSING = "false";
  let createCalls = 0;
  const prisma = createOperationPrisma([
    baseClient({ id: "test-1", isTest: true, source: "api_test" })
  ]);
  const service = new OperationService(prisma, {
    create: async () => {
      createCalls += 1;
      return { id: "consultation-1" };
    }
  });

  await assert.rejects(
    () =>
      service.runManualConsultation(
        "test-1",
        { providerCode: "goiania", sendEmail: false, dryRun: true, force: false },
        { tenantId: "tenant-1", workspaceId: "workspace-1" }
      ),
    BadRequestException
  );

  process.env.ALLOW_TEST_CLIENT_PROCESSING = "true";
  await service.runManualConsultation(
    "test-1",
    { providerCode: "goiania", sendEmail: false, dryRun: true, force: false },
    { tenantId: "tenant-1", workspaceId: "workspace-1" }
  );

  assert.equal(createCalls, 1);
  process.env.ALLOW_TEST_CLIENT_PROCESSING = previous;
});

test("EmailTemplateService preview substitui variaveis nomeadas e alias posicionais sem executar codigo", async () => {
  const previous = process.env.EMAIL_USE_CUSTOM_TEMPLATE;
  process.env.EMAIL_USE_CUSTOM_TEMPLATE = "false";
  const prisma = {
    emailTemplate: {
      findFirst: async () => ({
        id: "template-1",
        key: "municipal_debts_found",
        name: "Envio de taxas",
        subject: "Envio de taxas {{1}}",
        greeting: "Ola, {{cliente}}.",
        body: "Cidade: {{cidade}}\nDesconhecida: {{desconhecida}}\nNao executar: {{constructor}}",
        signature: "Equipe",
        isActive: true,
        updatedAt: new Date("2026-06-15T10:00:00.000Z")
      })
    }
  };
  const service = new EmailTemplateService(prisma);

  const preview = await service.previewOperationTemplate({
    tenantId: "tenant-1",
    workspaceId: "workspace-1",
    variables: {
      cidade: "Goiania",
      cliente: "Empresa Exemplo"
    }
  });

  assert.equal(preview.preview.subject, "Taxas municipais disponiveis - Goiania");
  assert.equal(preview.preview.bodyText.includes("Ola, Empresa Exemplo."), true);
  assert.equal(preview.preview.bodyText.includes("Identificamos taxas municipais vinculadas ao seu cadastro junto à Prefeitura de Goiania."), true);
  assert.equal(preview.preview.bodyHtml.includes("Falar com o suporte no WhatsApp"), true);
  assert.equal(preview.preview.bodyText.includes("{{desconhecida}}"), false);
  assert.equal(preview.preview.bodyText.includes("{{constructor}}"), false);
  assert.equal(preview.preview.metadata.unresolvedPlaceholders.length, 0);
  assert.equal(preview.preview.metadata.templateMode, "backend-default");

  process.env.EMAIL_USE_CUSTOM_TEMPLATE = previous;
});
