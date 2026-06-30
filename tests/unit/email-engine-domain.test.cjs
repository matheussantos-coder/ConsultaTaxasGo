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

const { ConflictException, NotFoundException } = require("../../apps/fiscal-gateway-api/node_modules/@nestjs/common");
const { ClientsService } = require("../../apps/fiscal-gateway-api/src/modules/clients/clients.service.ts");
const { EmailRecipientResolver } = require("../../apps/fiscal-gateway-api/src/modules/email/email-recipient-resolver.service.ts");
const { EmailDispatchService } = require("../../apps/fiscal-gateway-api/src/modules/email/email-dispatch.service.ts");
const { EmailAutoDispatchConfigService } = require("../../apps/fiscal-gateway-api/src/modules/email/email-auto-dispatch-config.service.ts");
const { EmailAutoDispatchService } = require("../../apps/fiscal-gateway-api/src/modules/email/email-auto-dispatch.service.ts");
const { EmailDispatchStatusService } = require("../../apps/fiscal-gateway-api/src/modules/email/email-dispatch-status.service.ts");
const { EmailDispatchSenderService } = require("../../apps/fiscal-gateway-api/src/modules/email/email-dispatch-sender.service.ts");
const { EmailAttachmentDeliveryService } = require("../../apps/fiscal-gateway-api/src/modules/email/email-attachment-delivery.service.ts");
const { LocawebSmtpClient, LocawebSmtpClientError } = require("../../apps/fiscal-gateway-api/src/modules/email/locaweb-smtp.client.ts");

function createEmailDispatchConfigStub(overrides = {}) {
  return {
    shouldSendOnlyWhenDebts: () => true,
    requirePdfAttachment: () => false,
    isTestModeEnabled: () => false,
    getTestRecipient: () => "matheus.santos@imobi.tech",
    isProviderDeliveryRequired: () => true,
    ...overrides
  };
}

function createAttachmentDeliveryStub(overrides = {}) {
  return {
    buildDeliveryPlan: () => ({
      blockingReason: null,
      deliveryMode: "attachment",
      deliveryValidated: true,
      secureLinks: [],
      secureLinkDeliveryAvailable: false,
      secureLinkExternallyReachable: false
    }),
    providerSupportsAttachments: () => true,
    ...overrides
  };
}

function createBasePrismaMock() {
  const prisma = {
    client: {
      findFirst: async () => null,
      create: async ({ data }) => ({
        id: "client-1",
        ...data,
        taxpayerId: data.taxpayerId ?? null,
        metadata: data.metadata ?? null,
        createdAt: new Date("2026-06-03T10:00:00.000Z"),
        updatedAt: new Date("2026-06-03T10:00:00.000Z")
      })
    },
    clientContact: {
      findFirst: async () => null,
      findMany: async () => [],
      updateMany: async () => ({ count: 1 }),
      create: async ({ data }) => ({
        id: "contact-1",
        ...data,
        name: data.name ?? null,
        metadata: data.metadata ?? null,
        verifiedAt: null,
        createdAt: new Date("2026-06-03T10:00:00.000Z"),
        updatedAt: new Date("2026-06-03T10:00:00.000Z")
      })
    },
    provider: {
      findUnique: async () => ({ id: "provider-1", code: "aparecida", name: "Aparecida" })
    },
    clientProviderAccount: {
      findFirst: async () => null,
      create: async ({ data }) => ({
        id: "provider-account-1",
        ...data,
        taxpayerId: data.taxpayerId ?? null,
        externalAccountRef: data.externalAccountRef ?? null,
        metadata: data.metadata ?? null,
        createdAt: new Date("2026-06-03T10:00:00.000Z"),
        updatedAt: new Date("2026-06-03T10:00:00.000Z")
      })
    },
    consultation: {
      findFirst: async () => null
    },
    consultationEvidence: {
      findMany: async () => []
    },
    emailDispatch: {
      create: async ({ data }) => ({
        id: "dispatch-1",
        ...data,
        consultationId: data.consultationId ?? null,
        providerId: data.providerId ?? null,
        clientProviderAccountId: data.clientProviderAccountId ?? null,
        bodyHtml: data.bodyHtml ?? null,
        ccEmails: data.ccEmails ?? [],
        bccEmails: data.bccEmails ?? [],
        headers: data.headers ?? null,
        providerMessageId: null,
        providerLocation: null,
        providerHttpStatus: null,
        scheduledFor: null,
        dispatchedAt: null,
        acceptedAt: null,
        failedAt: null,
        lastStatusCheckAt: null,
        lastErrorCode: null,
        lastErrorMessage: null,
        metadata: data.metadata ?? null,
        createdAt: new Date("2026-06-03T10:00:00.000Z"),
        updatedAt: new Date("2026-06-03T10:00:00.000Z")
      }),
      findFirst: async () => null,
      update: async ({ where, data }) => ({
        id: where.id,
        tenantId: "tenant-1",
        workspaceId: "workspace-1",
        clientId: "client-1",
        consultationId: "consultation-1",
        providerId: "provider-1",
        clientProviderAccountId: "provider-account-1",
        correlationId: "corr-1",
        channel: "EMAIL",
        templateKey: data.templateKey ?? "municipal_debts_found",
        subject: data.subject ?? "Assunto",
        bodyText: data.bodyText ?? "Body",
        bodyHtml: data.bodyHtml ?? null,
        fromEmail: data.fromEmail ?? process.env.EMAIL_FROM_ADDRESS ?? "dry-run@fiscal.local",
        toEmails: ["cliente@real.com"],
        ccEmails: [],
        bccEmails: [],
        headers: { "x-email-mode": "dry-run" },
        status: data.status ?? "READY",
        providerName: data.providerName ?? "locaweb-smtp-dry-run",
        providerMessageId: data.providerMessageId ?? null,
        providerLocation: data.providerLocation ?? null,
        providerHttpStatus: data.providerHttpStatus ?? null,
        scheduledFor: null,
        requestedAt: new Date("2026-06-03T10:00:00.000Z"),
        dispatchedAt: data.dispatchedAt ?? null,
        acceptedAt: data.acceptedAt ?? null,
        failedAt: data.failedAt ?? null,
        lastStatusCheckAt: data.lastStatusCheckAt ?? null,
        lastErrorCode: data.lastErrorCode ?? null,
        lastErrorMessage: data.lastErrorMessage ?? null,
        metadata: data.metadata ?? null,
        createdAt: new Date("2026-06-03T10:00:00.000Z"),
        updatedAt: new Date("2026-06-03T10:00:00.000Z")
      })
    },
    emailAttachment: {
      create: async ({ data }) => ({
        id: `attachment-${data.fileName}`,
        ...data,
        providerAttachmentRef: null,
        metadata: data.metadata ?? null,
        createdAt: new Date("2026-06-03T10:00:00.000Z")
      }),
      updateMany: async () => ({ count: 1 })
    },
    emailEvent: {
      createMany: async () => ({ count: 1 }),
      findMany: async () => []
    },
  };

  prisma.$transaction = async (callback) => callback(prismaTransactionFacade(prisma));

  return prisma;
}

function prismaTransactionFacade(source) {
  return {
    clientContact: source.clientContact
  };
}

test("ClientsService cria cliente com documento normalizado", async () => {
  const prisma = createBasePrismaMock();
  const service = new ClientsService(prisma);

  const result = await service.create(
    {
      name: "Cliente Exemplo",
      document: "54.067.594/0001-87",
      documentType: "CNPJ"
    },
    {
      tenantId: "tenant-1",
      workspaceId: "workspace-1"
    }
  );

  assert.equal(result.document, "54067594000187");
  assert.equal(result.documentType, "CNPJ");
});

test("ClientsService bloqueia duplicidade de cliente por tenant/workspace/documento", async () => {
  const prisma = createBasePrismaMock();
  prisma.client.findFirst = async () => ({ id: "existing-client" });
  const service = new ClientsService(prisma);

  await assert.rejects(
    () =>
      service.create(
        {
          name: "Cliente Duplicado",
          document: "54.067.594/0001-87",
          documentType: "CNPJ"
        },
        {
          tenantId: "tenant-1",
          workspaceId: "workspace-1"
        }
      ),
    ConflictException
  );
});

test("ClientsService cria contato e EmailRecipientResolver escolhe contato principal", async () => {
  const prisma = createBasePrismaMock();
  prisma.client.findFirst = async () => ({
    id: "client-1",
    tenantId: "tenant-1",
    workspaceId: "workspace-1"
  });
  prisma.clientContact.findMany = async () => ([
    {
      id: "contact-1",
      email: "financeiro@cliente.com",
      name: "Financeiro",
      role: "FINANCE",
      isPrimary: true,
      isBilling: true,
      isActive: true,
      createdAt: new Date("2026-06-03T10:00:00.000Z")
    }
  ]);

  const clientsService = new ClientsService(prisma);
  const resolver = new EmailRecipientResolver(prisma);

  const createdContact = await clientsService.addContact(
    "client-1",
    {
      email: "financeiro@cliente.com",
      role: "FINANCE",
      isPrimary: true,
      isBilling: true,
      isActive: true
    },
    {
      tenantId: "tenant-1",
      workspaceId: "workspace-1"
    }
  );

  const resolved = await resolver.resolve("client-1");

  assert.equal(createdContact.email, "financeiro@cliente.com");
  assert.deepEqual(resolved.toEmails, ["financeiro@cliente.com"]);
  assert.equal(resolved.primaryContactId, "contact-1");
});

test("ClientsService bloqueia provider inexistente ao criar provider account", async () => {
  const prisma = createBasePrismaMock();
  prisma.client.findFirst = async () => ({
    id: "client-1",
    tenantId: "tenant-1",
    workspaceId: "workspace-1"
  });
  prisma.provider.findUnique = async () => null;
  const service = new ClientsService(prisma);

  await assert.rejects(
    () =>
      service.addProviderAccount(
        "client-1",
        {
          providerId: "missing-provider",
          municipalRegistration: "45282371"
        },
        {
          tenantId: "tenant-1",
          workspaceId: "workspace-1"
        }
      ),
    NotFoundException
  );
});

test("ClientsService isola tenant/workspace ao buscar cliente", async () => {
  const prisma = createBasePrismaMock();
  prisma.client.findFirst = async () => null;
  const service = new ClientsService(prisma);

  await assert.rejects(
    () =>
      service.ensureClient("client-1", {
        tenantId: "tenant-x",
        workspaceId: "workspace-x"
      }),
    NotFoundException
  );
});

test("EmailDispatchService cria dry-run com attachments e eventos sem envio externo", async () => {
  const previousFrom = process.env.EMAIL_FROM_ADDRESS;
  process.env.EMAIL_FROM_ADDRESS = "no-reply@envio.imobitechbrasil.com.br";
  let providerSendCalled = false;
  const prisma = createBasePrismaMock();
  prisma.consultation.findFirst = async () => ({
    id: "consultation-1",
    tenantId: "tenant-1",
    workspaceId: "workspace-1",
    providerId: "provider-1",
    municipalRegistration: "45282371",
    requestedAt: new Date("2026-06-03T10:00:00.000Z"),
    provider: { code: "aparecida", name: "Aparecida de Goiania" },
    normalizedDebts: [
      {
        debtType: "TAXA",
        debtYear: 2026,
        debtReference: "2026-06",
        dueDate: new Date("2026-06-10T00:00:00.000Z"),
        totalAmount: 150.5,
        externalId: "duam-123",
        metadata: {}
      }
    ],
    evidences: [],
    pdfInterceptions: [],
    rawPayloads: []
  });
  prisma.clientProviderAccount.findFirst = async () => ({
    id: "provider-account-1"
  });
  prisma.client.findFirst = async () => ({
    id: "client-1",
    tenantId: "tenant-1",
    workspaceId: "workspace-1",
    name: "Cliente Teste",
    document: "54999999000187",
    status: "ACTIVE",
    processingBlocked: false,
    isTest: false
  });

  const clientsService = {
    async ensureClient() {
      return { id: "client-1" };
    }
  };
  const recipientResolver = {
    async resolve() {
      return {
        clientId: "client-1",
        primaryContactId: "contact-1",
        toEmails: ["financeiro@cliente.com"],
        ccEmails: [],
        bccEmails: [],
        metadata: { resolvedBy: "test" }
      };
    }
  };
  const templateService = {
    renderOperationTemplateFromPayload() {
      return {
        templateKey: "municipal_debts_found",
        subject: "[DRY-RUN] Aparecida - 2 debito(s) localizados",
        bodyText: "dry-run body",
        bodyHtml: "<p>dry-run</p>",
        metadata: { debtsCount: 2 }
      };
    }
  };
  const attachmentResolver = {
    async resolve() {
      return {
        attachments: [
          {
            consultationEvidenceId: "evidence-1",
            sourceType: "CONSULTATION_EVIDENCE",
            fileName: "duam.pdf",
            filePath: "storage/guides/aparecida/duam.pdf",
            mimeType: "application/pdf",
            checksum: "sha256",
            attachIntent: "LINK_ONLY",
            attachStatus: "LINKED_ONLY",
            metadata: { providerAttachmentSupport: "unconfirmed" }
          }
        ]
      };
    }
  };
  const emailEventService = {
    async createMany(emailDispatchId, source, events) {
      providerSendCalled = false;
      return events.map((event, index) => ({
        id: `event-${index + 1}`,
        emailDispatchId,
        providerMessageId: null,
        eventType: event.eventType,
        eventAt: new Date("2026-06-03T10:00:00.000Z"),
        source,
        payload: event.payload ?? null,
        createdAt: new Date("2026-06-03T10:00:00.000Z")
      }));
    }
  };

  const service = new EmailDispatchService(
    prisma,
    clientsService,
    recipientResolver,
    templateService,
    attachmentResolver,
    createAttachmentDeliveryStub(),
    emailEventService,
    createEmailDispatchConfigStub()
  );

  const result = await service.createDryRun(
    {
      clientId: "client-1",
      consultationId: "consultation-1",
      templateKey: "municipal_debts_found",
      includeAttachments: true
    },
    {
      tenantId: "tenant-1",
      workspaceId: "workspace-1",
      correlationId: "corr-1"
    }
  );

  assert.equal(result.dispatch.status, "READY");
  assert.equal(result.dispatch.fromEmail, "no-reply@envio.imobitechbrasil.com.br");
  assert.equal(result.dispatch.providerName, "locaweb-smtp-dry-run");
  assert.equal(result.dispatch.providerMessageId, null);
  assert.equal(result.attachments.length, 1);
  assert.equal(result.attachments[0].attachStatus, "LINKED_ONLY");
  assert.deepEqual(
    result.events.map((event) => event.eventType),
    ["DISPATCH_CREATED", "RECIPIENT_RESOLVED", "ATTACHMENT_LINKED", "DRY_RUN_CREATED"]
  );
  assert.equal(providerSendCalled, false);
  process.env.EMAIL_FROM_ADDRESS = previousFrom;
});

test("EmailDispatchService usa fallback dry-run@fiscal.local quando EMAIL_FROM_ADDRESS esta ausente", async () => {
  const previousFrom = process.env.EMAIL_FROM_ADDRESS;
  delete process.env.EMAIL_FROM_ADDRESS;

  const prisma = createBasePrismaMock();
  prisma.consultation.findFirst = async () => ({
    id: "consultation-1",
    tenantId: "tenant-1",
    workspaceId: "workspace-1",
    providerId: "provider-1",
    municipalRegistration: "45282371",
    requestedAt: new Date("2026-06-03T10:00:00.000Z"),
    provider: { code: "aparecida", name: "Aparecida de Goiania" },
    normalizedDebts: [
      {
        debtType: "TAXA",
        debtYear: 2026,
        debtReference: "2026-06",
        dueDate: new Date("2026-06-10T00:00:00.000Z"),
        totalAmount: 150.5,
        externalId: "duam-123",
        metadata: {}
      }
    ],
    evidences: [],
    pdfInterceptions: [],
    rawPayloads: []
  });
  prisma.clientProviderAccount.findFirst = async () => ({ id: "provider-account-1" });
  prisma.client.findFirst = async () => ({
    id: "client-1",
    tenantId: "tenant-1",
    workspaceId: "workspace-1",
    name: "Cliente Teste",
    document: "54999999000187",
    status: "ACTIVE",
    processingBlocked: false,
    isTest: false
  });

  const service = new EmailDispatchService(
    prisma,
    { async ensureClient() { return { id: "client-1" }; } },
    {
      async resolve() {
        return {
          clientId: "client-1",
          primaryContactId: "contact-1",
          toEmails: ["financeiro@cliente.com"],
          ccEmails: [],
          bccEmails: []
        };
      }
    },
    {
      renderOperationTemplateFromPayload() {
        return {
          templateKey: "municipal_debts_found",
          subject: "Assunto",
          bodyText: "Body",
          bodyHtml: "<p>Body</p>"
        };
      }
    },
    {
      async resolve() {
        return { attachments: [] };
      }
    },
    createAttachmentDeliveryStub(),
    {
      async createMany(emailDispatchId, source, events) {
        return events.map((event, index) => ({
          id: `event-${index + 1}`,
          emailDispatchId,
          providerMessageId: null,
          eventType: event.eventType,
          eventAt: new Date("2026-06-03T10:00:00.000Z"),
          source,
          payload: event.payload ?? null,
          createdAt: new Date("2026-06-03T10:00:00.000Z")
        }));
      }
    },
    createEmailDispatchConfigStub()
  );

  const result = await service.createDryRun(
    {
      clientId: "client-1",
      consultationId: "consultation-1",
      templateKey: "municipal_debts_found",
      includeAttachments: false
    },
    {
      tenantId: "tenant-1",
      workspaceId: "workspace-1",
      correlationId: "corr-1"
    }
  );

  assert.equal(result.dispatch.fromEmail, "dry-run@fiscal.local");
  process.env.EMAIL_FROM_ADDRESS = previousFrom;
});

test("EmailDispatchService simula dry-run sem criar EmailDispatch real nem providerMessageId", async () => {
  let emailDispatchCreated = false;
  const prisma = createBasePrismaMock();
  prisma.emailDispatch.create = async () => {
    emailDispatchCreated = true;
    throw new Error("nao deveria persistir dispatch real");
  };
  prisma.consultation.findFirst = async () => ({
    id: "consultation-1",
    tenantId: "tenant-1",
    workspaceId: "workspace-1",
    providerId: "provider-1",
    municipalRegistration: "45282371",
    requestedAt: new Date("2026-06-03T10:00:00.000Z"),
    provider: { code: "aparecida", name: "Aparecida de Goiania" },
    normalizedDebts: [
      {
        debtType: "TAXA",
        debtYear: 2026,
        debtReference: "2026-06",
        dueDate: new Date("2026-06-10T00:00:00.000Z"),
        totalAmount: 150.5,
        externalId: "duam-123",
        metadata: {}
      }
    ],
    evidences: [],
    pdfInterceptions: [],
    rawPayloads: []
  });
  prisma.client.findFirst = async () => ({
    id: "client-1",
    tenantId: "tenant-1",
    workspaceId: "workspace-1",
    name: "Cliente Teste",
    document: "54999999000187",
    status: "ACTIVE",
    processingBlocked: false,
    isTest: false
  });

  const service = new EmailDispatchService(
    prisma,
    { async ensureClient() { return { id: "client-1" }; } },
    {
      async resolve() {
        return {
          clientId: "client-1",
          primaryContactId: "contact-1",
          toEmails: ["financeiro@cliente.com"],
          ccEmails: [],
          bccEmails: [],
          metadata: { resolvedBy: "test" }
        };
      }
    },
    {
      renderOperationTemplateFromPayload() {
        return {
          templateKey: "municipal_debts_found",
          subject: "Assunto",
          bodyText: "Body",
          bodyHtml: "<p>Body</p>",
          metadata: { ok: true }
        };
      }
    },
    {
      async resolve() {
        return {
          attachments: [
            {
              consultationEvidenceId: "evidence-1",
              sourceType: "CONSULTATION_EVIDENCE",
              fileName: "duam.pdf",
              filePath: "storage/guides/aparecida/duam.pdf",
              mimeType: "application/pdf",
              checksum: "sha256",
              attachIntent: "ATTACH",
              attachStatus: "READY",
              metadata: {}
            }
          ],
          validations: []
        };
      }
    },
    createAttachmentDeliveryStub(),
    { async createMany() { return []; } },
    createEmailDispatchConfigStub({ requirePdfAttachment: () => true })
  );

  const result = await service.simulateDryRun(
    {
      clientId: "client-1",
      consultationId: "consultation-1",
      templateKey: "municipal_debts_found",
      includeAttachments: true
    },
    {
      tenantId: "tenant-1",
      workspaceId: "workspace-1",
      correlationId: "corr-1"
    }
  );

  assert.equal(emailDispatchCreated, false);
  assert.equal(result.realEmailDispatchCreated, false);
  assert.equal(result.providerSubmissionAttempted, false);
  assert.equal(result.providerMessageId, null);
  assert.equal(result.attachmentCount, 1);
});

test("LocawebSmtpClient monta headers corretos e extrai providerMessageId da Location", async () => {
  const originalFetch = global.fetch;
  const originalToken = process.env.LOCAWEB_SMTP_TOKEN;
  process.env.LOCAWEB_SMTP_TOKEN = "token-secreto";

  let capturedHeaders = null;
  global.fetch = async (_url, init) => {
    capturedHeaders = init.headers;
    return new Response(JSON.stringify({ ok: true }), {
      status: 201,
      headers: {
        location: "https://api.smtplw.com.br/v1/messages/abc123"
      }
    });
  };

  try {
    const client = new LocawebSmtpClient();
    const result = await client.sendMessage({
      from: "origem@teste.com",
      to: "destino@teste.com",
      subject: "Assunto",
      body: "Corpo"
    });

    assert.equal(capturedHeaders["x-auth-token"], "token-secreto");
    assert.equal(capturedHeaders["content-type"], "application/json");
    assert.equal(result.accepted, true);
    assert.equal(result.providerMessageId, "abc123");
  } finally {
    global.fetch = originalFetch;
    process.env.LOCAWEB_SMTP_TOKEN = originalToken;
  }
});

test("EmailDispatchSenderService em dry-run nao chama HTTP e sobrescreve destinatario em test mode", async () => {
  const previous = {
    mode: process.env.EMAIL_DELIVERY_MODE,
    testMode: process.env.EMAIL_TEST_MODE,
    testRecipient: process.env.EMAIL_TEST_RECIPIENT,
    attachmentSupport: process.env.LOCAWEB_SMTP_ATTACHMENT_SUPPORT
  };
  process.env.EMAIL_DELIVERY_MODE = "dry-run";
  process.env.EMAIL_TEST_MODE = "true";
  process.env.EMAIL_TEST_RECIPIENT = "matheus.santos@imobi.tech";
  process.env.LOCAWEB_SMTP_ATTACHMENT_SUPPORT = "false";

  let providerCalled = false;
  const prisma = createBasePrismaMock();
  prisma.emailDispatch.findFirst = async () => ({
    id: "dispatch-1",
    tenantId: "tenant-1",
    workspaceId: "workspace-1",
    clientId: "client-1",
    consultationId: "consultation-1",
    providerId: "provider-1",
    clientProviderAccountId: "provider-account-1",
    correlationId: "corr-1",
    channel: "EMAIL",
    templateKey: "municipal_debts_found",
    subject: "Assunto",
    bodyText: "Body",
    bodyHtml: null,
    fromEmail: "origem@teste.com",
    toEmails: ["cliente@real.com"],
    ccEmails: [],
    bccEmails: [],
    headers: { "x-email-mode": "dry-run" },
    status: "READY",
    providerName: "locaweb-smtp-dry-run",
    providerMessageId: null,
    providerLocation: null,
    providerHttpStatus: null,
    scheduledFor: null,
    requestedAt: new Date("2026-06-03T10:00:00.000Z"),
    dispatchedAt: null,
    acceptedAt: null,
    failedAt: null,
    lastStatusCheckAt: null,
    lastErrorCode: null,
    lastErrorMessage: null,
    metadata: null,
    createdAt: new Date("2026-06-03T10:00:00.000Z"),
    updatedAt: new Date("2026-06-03T10:00:00.000Z"),
    attachments: [{ id: "attachment-1", attachStatus: "SKIPPED_BY_PROVIDER_LIMITATION" }]
  });

  const service = new EmailDispatchSenderService(
    prisma,
    {
      async createMany(emailDispatchId, source, events) {
        return events.map((event, index) => ({
          id: `event-${index + 1}`,
          emailDispatchId,
          providerMessageId: null,
          eventType: event.eventType,
          eventAt: new Date("2026-06-03T10:00:00.000Z"),
          source,
          payload: event.payload ?? null,
          createdAt: new Date("2026-06-03T10:00:00.000Z")
        }));
      }
    },
    {
      async sendMessage() {
        providerCalled = true;
        throw new Error("nao deveria chamar");
      }
    },
    createAttachmentDeliveryStub()
  );

  try {
    const result = await service.send({
      dispatchId: "dispatch-1",
      tenantId: "tenant-1",
      workspaceId: "workspace-1"
    });

    assert.equal(result.deliveryMode, "dry-run");
    assert.equal(result.providerCalled, false);
    assert.equal(result.testModeApplied, true);
    assert.deepEqual(result.effectiveRecipients, ["matheus.santos@imobi.tech"]);
    assert.equal(result.dispatch.status, "DRY_RUN");
    assert.equal(providerCalled, false);
  } finally {
    process.env.EMAIL_DELIVERY_MODE = previous.mode;
    process.env.EMAIL_TEST_MODE = previous.testMode;
    process.env.EMAIL_TEST_RECIPIENT = previous.testRecipient;
    process.env.LOCAWEB_SMTP_ATTACHMENT_SUPPORT = previous.attachmentSupport;
  }
});

test("EmailDispatchSenderService bloqueia modo real sem token", async () => {
  const previous = {
    mode: process.env.EMAIL_DELIVERY_MODE,
    realEnabled: process.env.EMAIL_REAL_SEND_ENABLED,
    token: process.env.LOCAWEB_SMTP_TOKEN,
    testMode: process.env.EMAIL_TEST_MODE,
    testRecipient: process.env.EMAIL_TEST_RECIPIENT
  };
  process.env.EMAIL_DELIVERY_MODE = "real";
  process.env.EMAIL_REAL_SEND_ENABLED = "true";
  process.env.LOCAWEB_SMTP_TOKEN = "";
  process.env.EMAIL_TEST_MODE = "true";
  process.env.EMAIL_TEST_RECIPIENT = "matheus.santos@imobi.tech";

  const prisma = createBasePrismaMock();
  prisma.emailDispatch.findFirst = async () => ({
    id: "dispatch-1",
    tenantId: "tenant-1",
    workspaceId: "workspace-1",
    clientId: "client-1",
    consultationId: "consultation-1",
    providerId: "provider-1",
    clientProviderAccountId: "provider-account-1",
    correlationId: "corr-1",
    channel: "EMAIL",
    templateKey: "municipal_debts_found",
    subject: "Assunto",
    bodyText: "Body",
    bodyHtml: null,
    fromEmail: "origem@teste.com",
    toEmails: ["cliente@real.com"],
    ccEmails: [],
    bccEmails: [],
    headers: {},
    status: "READY",
    providerName: "locaweb-smtp-dry-run",
    providerMessageId: null,
    providerLocation: null,
    providerHttpStatus: null,
    scheduledFor: null,
    requestedAt: new Date("2026-06-03T10:00:00.000Z"),
    dispatchedAt: null,
    acceptedAt: null,
    failedAt: null,
    lastStatusCheckAt: null,
    lastErrorCode: null,
    lastErrorMessage: null,
    metadata: null,
    createdAt: new Date("2026-06-03T10:00:00.000Z"),
    updatedAt: new Date("2026-06-03T10:00:00.000Z"),
    attachments: []
  });

  const service = new EmailDispatchSenderService(
    prisma,
    { async createMany() { return []; } },
    { async sendMessage() { throw new Error("nao deveria chamar"); } },
    createAttachmentDeliveryStub()
  );

  try {
    await assert.rejects(
      () =>
        service.send({
          dispatchId: "dispatch-1",
          tenantId: "tenant-1",
          workspaceId: "workspace-1"
        }),
      /BLOCKED_MISSING_LOCAWEB_TOKEN/
    );
  } finally {
    process.env.EMAIL_DELIVERY_MODE = previous.mode;
    process.env.EMAIL_REAL_SEND_ENABLED = previous.realEnabled;
    process.env.LOCAWEB_SMTP_TOKEN = previous.token;
    process.env.EMAIL_TEST_MODE = previous.testMode;
    process.env.EMAIL_TEST_RECIPIENT = previous.testRecipient;
  }
});

test("EmailDispatchSenderService em modo real aceita 201 e falha categorizada 401", async () => {
  const previous = {
    mode: process.env.EMAIL_DELIVERY_MODE,
    realEnabled: process.env.EMAIL_REAL_SEND_ENABLED,
    token: process.env.LOCAWEB_SMTP_TOKEN,
    testMode: process.env.EMAIL_TEST_MODE,
    from: process.env.EMAIL_FROM_ADDRESS,
    allowRealRecipients: process.env.EMAIL_ALLOW_REAL_RECIPIENTS,
    realRecipientAllowlist: process.env.EMAIL_REAL_RECIPIENT_ALLOWLIST
  };
  process.env.EMAIL_DELIVERY_MODE = "real";
  process.env.EMAIL_REAL_SEND_ENABLED = "true";
  process.env.LOCAWEB_SMTP_TOKEN = "token";
  process.env.EMAIL_TEST_MODE = "false";
  process.env.EMAIL_FROM_ADDRESS = "no-reply@envio.imobitechbrasil.com.br";
  process.env.EMAIL_ALLOW_REAL_RECIPIENTS = "true";
  process.env.EMAIL_REAL_RECIPIENT_ALLOWLIST = "cliente@real.com";

  const baseDispatch = {
    id: "dispatch-1",
    tenantId: "tenant-1",
    workspaceId: "workspace-1",
    clientId: "client-1",
    consultationId: "consultation-1",
    providerId: "provider-1",
    clientProviderAccountId: "provider-account-1",
    correlationId: "corr-1",
    channel: "EMAIL",
    templateKey: "municipal_debts_found",
    subject: "Assunto",
    bodyText: "Body",
    bodyHtml: null,
    fromEmail: "origem@teste.com",
    toEmails: ["cliente@real.com"],
    ccEmails: [],
    bccEmails: [],
    headers: {},
    status: "READY",
    providerName: "locaweb-smtp-dry-run",
    providerMessageId: null,
    providerLocation: null,
    providerHttpStatus: null,
    scheduledFor: null,
    requestedAt: new Date("2026-06-03T10:00:00.000Z"),
    dispatchedAt: null,
    acceptedAt: null,
    failedAt: null,
    lastStatusCheckAt: null,
    lastErrorCode: null,
    lastErrorMessage: null,
    metadata: null,
    createdAt: new Date("2026-06-03T10:00:00.000Z"),
    updatedAt: new Date("2026-06-03T10:00:00.000Z"),
    attachments: []
  };

  const prismaOk = createBasePrismaMock();
  prismaOk.emailDispatch.findFirst = async () => baseDispatch;
  const recordedSuccessEvents = [];
  const serviceOk = new EmailDispatchSenderService(
    prismaOk,
    {
      async createMany(emailDispatchId, source, events) {
        recordedSuccessEvents.push(...events);
        return events.map((event, index) => ({
          id: `event-${index + 1}`,
          emailDispatchId,
          providerMessageId: event.providerMessageId ?? null,
          eventType: event.eventType,
          eventAt: new Date("2026-06-03T10:00:00.000Z"),
          source,
          payload: event.payload ?? null,
          createdAt: new Date("2026-06-03T10:00:00.000Z")
        }));
      }
    },
    {
      async sendMessage() {
        return {
          httpStatus: 201,
          accepted: true,
          locationHeader: "https://api.smtplw.com.br/v1/messages/msg-123",
          providerMessageId: "msg-123"
        };
      }
    },
    createAttachmentDeliveryStub()
  );

  const success = await serviceOk.send({
    dispatchId: "dispatch-1",
    tenantId: "tenant-1",
    workspaceId: "workspace-1"
  });
  assert.equal(success.dispatch.status, "ACCEPTED");
  assert.equal(success.dispatch.fromEmail, "no-reply@envio.imobitechbrasil.com.br");
  assert.equal(success.dispatch.providerName, "locaweb");
  assert.equal(success.dispatch.providerMessageId, "msg-123");
  assert.equal(success.dispatch.metadata.providerAccepted, true);
  assert.equal(success.dispatch.metadata.deliveryConfirmed, false);
  assert.equal(success.dispatch.metadata.inboxConfirmed, false);
  assert.equal(success.dispatch.metadata.attachmentPayloadValidated, true);
  assert.equal(success.dispatch.metadata.attachmentInboxConfirmed, false);
  assert.equal(success.dispatch.metadata.providerSubmitStatus, "SENT");
  assert.equal(success.dispatch.metadata.inboxDeliveryStatus, "UNKNOWN");
  assert.equal(success.dispatch.metadata.providerDeliveryStage, "PROVIDER_ACCEPTED");
  assert.equal(success.dispatch.metadata.providerDeliveryRequired, true);
  assert.equal(success.dispatch.metadata.operationalDeliveryReady, false);
  assert.equal(success.dispatch.metadata.deliveryReadinessReason, "PROVIDER_ACCEPTED_NOT_SENT");
  assert.equal(success.dispatch.metadata.providerRequestAudit.requestMethod, "POST");
  assert.equal(success.dispatch.metadata.providerRequestAudit.contentTypeMultipartMixed, false);
  assert.equal(
    recordedSuccessEvents.find((event) => event.eventType === "PROVIDER_REQUESTED")?.payload.fromEmail,
    "no******@envio.imobitechbrasil.com.br"
  );

  const prismaFail = createBasePrismaMock();
  prismaFail.emailDispatch.findFirst = async () => baseDispatch;
  const serviceFail = new EmailDispatchSenderService(
    prismaFail,
    {
      async createMany(emailDispatchId, source, events) {
        return events.map((event, index) => ({
          id: `event-${index + 1}`,
          emailDispatchId,
          providerMessageId: event.providerMessageId ?? null,
          eventType: event.eventType,
          eventAt: new Date("2026-06-03T10:00:00.000Z"),
          source,
          payload: event.payload ?? null,
          createdAt: new Date("2026-06-03T10:00:00.000Z")
        }));
      }
    },
    {
      async sendMessage() {
        throw new LocawebSmtpClientError("LOCAWEB_SMTP_UNAUTHORIZED", "LOCAWEB_SMTP_UNAUTHORIZED", 401);
      }
    },
    createAttachmentDeliveryStub()
  );

  const failed = await serviceFail.send({
    dispatchId: "dispatch-1",
    tenantId: "tenant-1",
    workspaceId: "workspace-1"
  });
  assert.equal(failed.dispatch.status, "FAILED");
  assert.equal(failed.dispatch.providerName, "locaweb");
  assert.equal(failed.dispatch.lastErrorCode, "LOCAWEB_SMTP_UNAUTHORIZED");

  process.env.EMAIL_DELIVERY_MODE = previous.mode;
  process.env.EMAIL_REAL_SEND_ENABLED = previous.realEnabled;
  process.env.LOCAWEB_SMTP_TOKEN = previous.token;
  process.env.EMAIL_TEST_MODE = previous.testMode;
  process.env.EMAIL_FROM_ADDRESS = previous.from;
  process.env.EMAIL_ALLOW_REAL_RECIPIENTS = previous.allowRealRecipients;
  process.env.EMAIL_REAL_RECIPIENT_ALLOWLIST = previous.realRecipientAllowlist;
});

test("EmailDispatchSenderService em modo real bloqueia destinatario fora da allowlist", async () => {
  const previous = {
    mode: process.env.EMAIL_DELIVERY_MODE,
    realEnabled: process.env.EMAIL_REAL_SEND_ENABLED,
    token: process.env.LOCAWEB_SMTP_TOKEN,
    testMode: process.env.EMAIL_TEST_MODE,
    from: process.env.EMAIL_FROM_ADDRESS,
    allowRealRecipients: process.env.EMAIL_ALLOW_REAL_RECIPIENTS,
    realRecipientAllowlist: process.env.EMAIL_REAL_RECIPIENT_ALLOWLIST
  };
  process.env.EMAIL_DELIVERY_MODE = "real";
  process.env.EMAIL_REAL_SEND_ENABLED = "true";
  process.env.LOCAWEB_SMTP_TOKEN = "token";
  process.env.EMAIL_TEST_MODE = "false";
  process.env.EMAIL_FROM_ADDRESS = "no-reply@envio.imobitechbrasil.com.br";
  process.env.EMAIL_ALLOW_REAL_RECIPIENTS = "true";
  process.env.EMAIL_REAL_RECIPIENT_ALLOWLIST = "aprovado@cliente.com";

  const prisma = createBasePrismaMock();
  prisma.emailDispatch.findFirst = async () => ({
    id: "dispatch-1",
    tenantId: "tenant-1",
    workspaceId: "workspace-1",
    clientId: "client-1",
    consultationId: "consultation-1",
    providerId: "provider-1",
    clientProviderAccountId: "provider-account-1",
    correlationId: "corr-1",
    channel: "EMAIL",
    templateKey: "municipal_debts_found",
    subject: "Assunto",
    bodyText: "Body",
    bodyHtml: null,
    fromEmail: "origem@teste.com",
    toEmails: ["cliente@real.com"],
    ccEmails: [],
    bccEmails: [],
    headers: {},
    status: "READY",
    providerName: "locaweb-smtp-dry-run",
    providerMessageId: null,
    providerLocation: null,
    providerHttpStatus: null,
    scheduledFor: null,
    requestedAt: new Date("2026-06-03T10:00:00.000Z"),
    dispatchedAt: null,
    acceptedAt: null,
    failedAt: null,
    lastStatusCheckAt: null,
    lastErrorCode: null,
    lastErrorMessage: null,
    metadata: null,
    createdAt: new Date("2026-06-03T10:00:00.000Z"),
    updatedAt: new Date("2026-06-03T10:00:00.000Z"),
    attachments: []
  });

  const service = new EmailDispatchSenderService(
    prisma,
    { async createMany() { return []; } },
    { async sendMessage() { throw new Error("nao deveria enviar"); } },
    createAttachmentDeliveryStub()
  );

  await assert.rejects(
    () => service.send({
      dispatchId: "dispatch-1",
      tenantId: "tenant-1",
      workspaceId: "workspace-1"
    }),
    /BLOCKED_REAL_RECIPIENT_NOT_ALLOWLISTED/
  );

  process.env.EMAIL_DELIVERY_MODE = previous.mode;
  process.env.EMAIL_REAL_SEND_ENABLED = previous.realEnabled;
  process.env.LOCAWEB_SMTP_TOKEN = previous.token;
  process.env.EMAIL_TEST_MODE = previous.testMode;
  process.env.EMAIL_FROM_ADDRESS = previous.from;
  process.env.EMAIL_ALLOW_REAL_RECIPIENTS = previous.allowRealRecipients;
  process.env.EMAIL_REAL_RECIPIENT_ALLOWLIST = previous.realRecipientAllowlist;
});

test("EmailDispatchStatusService consulta provider e persiste STATUS_POLLED", async () => {
  const prisma = createBasePrismaMock();
  prisma.emailDispatch.findFirst = async () => ({
    id: "dispatch-1",
    tenantId: "tenant-1",
    workspaceId: "workspace-1",
    clientId: "client-1",
    consultationId: "consultation-1",
    providerId: "provider-1",
    clientProviderAccountId: "provider-account-1",
    correlationId: "corr-1",
    channel: "EMAIL",
    templateKey: "municipal_debts_found",
    subject: "Assunto",
    bodyText: "Body",
    bodyHtml: null,
    fromEmail: "origem@teste.com",
    toEmails: ["cliente@real.com"],
    ccEmails: [],
    bccEmails: [],
    headers: {},
    status: "ACCEPTED",
    providerName: "locaweb",
    providerMessageId: "msg-123",
    providerLocation: "https://api.smtplw.com.br/v1/messages/msg-123",
    providerHttpStatus: 201,
    scheduledFor: null,
    requestedAt: new Date("2026-06-03T10:00:00.000Z"),
    dispatchedAt: new Date("2026-06-03T10:01:00.000Z"),
    acceptedAt: new Date("2026-06-03T10:01:01.000Z"),
    failedAt: null,
    lastStatusCheckAt: null,
    lastErrorCode: null,
    lastErrorMessage: null,
    metadata: null,
    createdAt: new Date("2026-06-03T10:00:00.000Z"),
    updatedAt: new Date("2026-06-03T10:01:01.000Z")
  });

  const service = new EmailDispatchStatusService(
    prisma,
    {
      async createMany(emailDispatchId, source, events) {
        return events.map((event, index) => ({
          id: `event-${index + 1}`,
          emailDispatchId,
          providerMessageId: event.providerMessageId ?? null,
          eventType: event.eventType,
          eventAt: new Date("2026-06-03T10:02:00.000Z"),
          source,
          payload: event.payload ?? null,
          createdAt: new Date("2026-06-03T10:02:00.000Z")
        }));
      }
    },
    {
      async getMessageStatus() {
        return {
          httpStatus: 200,
          providerMessageId: "msg-123",
          found: true,
          status: "delivered",
          rawResponse: {
            data: {
              id: "msg-123",
              attributes: {
                from: "no-reply@envio.imobitechbrasil.com.br",
                to: ["matheus.santos@imobi.tech"],
                subject: "Assunto",
                status: "delivered",
                body: "should-not-be-stored"
              }
            }
          }
        };
      }
    }
  );

  const result = await service.pollStatus({
    dispatchId: "dispatch-1",
    tenantId: "tenant-1",
    workspaceId: "workspace-1"
  });

  assert.equal(result.dispatch.status, "DELIVERED");
  assert.equal(result.providerStatus, "delivered");
  assert.equal(result.providerHttpStatus, 200);
  assert.equal(result.statusAvailable, true);
  assert.ok(result.dispatch.lastStatusCheckAt);
  assert.ok(result.events.some((event) => event.eventType === "STATUS_POLLED"));
  assert.equal(result.dispatch.metadata.providerDeliveryStage, "PROVIDER_DELIVERED");
  assert.equal(result.dispatch.metadata.deliveryConfirmed, true);
  assert.equal(result.dispatch.metadata.inboxConfirmed, false);
  assert.equal(result.dispatch.metadata.attachmentInboxConfirmed, false);
  assert.equal(result.dispatch.metadata.operationalDeliveryReady, false);
  assert.equal(result.dispatch.metadata.deliveryReadinessReason, "INBOX_AND_ATTACHMENT_CONFIRMATION_PENDING");
  assert.equal(result.dispatch.metadata.lastStatusPoll.rawResponse.bodySummary.length, 20);
  assert.equal(result.dispatch.metadata.lastStatusPoll.rawResponse.to[0], "ma************@imobi.tech");
});

test("EmailDispatchStatusService mantem ACCEPTED e registra provider queued quando status e Enfileirado", async () => {
  const prisma = createBasePrismaMock();
  prisma.emailDispatch.findFirst = async () => ({
    id: "dispatch-1",
    tenantId: "tenant-1",
    workspaceId: "workspace-1",
    clientId: "client-1",
    consultationId: "consultation-1",
    providerId: "provider-1",
    clientProviderAccountId: "provider-account-1",
    correlationId: "corr-1",
    channel: "EMAIL",
    templateKey: "municipal_debts_found",
    subject: "Assunto",
    bodyText: "Body",
    bodyHtml: null,
    fromEmail: "origem@teste.com",
    toEmails: ["cliente@real.com"],
    ccEmails: [],
    bccEmails: [],
    headers: {},
    status: "ACCEPTED",
    providerName: "locaweb",
    providerMessageId: "msg-queue",
    providerLocation: "https://api.smtplw.com.br/v1/messages/msg-queue",
    providerHttpStatus: 201,
    scheduledFor: null,
    requestedAt: new Date("2026-06-03T10:00:00.000Z"),
    dispatchedAt: new Date("2026-06-03T10:01:00.000Z"),
    acceptedAt: new Date("2026-06-03T10:01:01.000Z"),
    failedAt: null,
    lastStatusCheckAt: null,
    lastErrorCode: null,
    lastErrorMessage: null,
    metadata: null,
    createdAt: new Date("2026-06-03T10:00:00.000Z"),
    updatedAt: new Date("2026-06-03T10:01:01.000Z")
  });

  const service = new EmailDispatchStatusService(
    prisma,
    {
      async createMany(emailDispatchId, source, events) {
        return events.map((event, index) => ({
          id: `event-${index + 1}`,
          emailDispatchId,
          providerMessageId: event.providerMessageId ?? null,
          eventType: event.eventType,
          eventAt: new Date("2026-06-03T10:02:00.000Z"),
          source,
          payload: event.payload ?? null,
          createdAt: new Date("2026-06-03T10:02:00.000Z")
        }));
      }
    },
    {
      async getMessageStatus() {
        return {
          httpStatus: 200,
          providerMessageId: "msg-queue",
          found: true,
          status: "Enfileirado",
          rawResponse: {
            data: {
              attributes: {
                status: "Enfileirado",
                headers: {
                  "Content-Type": "multipart/mixed; boundary=fiscal-test"
                },
                body: "Content-Disposition: attachment\r\nContent-Transfer-Encoding: base64"
              }
            }
          }
        };
      }
    }
  );

  const result = await service.pollStatus({
    dispatchId: "dispatch-1",
    tenantId: "tenant-1",
    workspaceId: "workspace-1"
  });

  assert.equal(result.dispatch.status, "ACCEPTED");
  assert.equal(result.dispatch.metadata.providerDeliveryStage, "PROVIDER_QUEUED");
  assert.equal(result.dispatch.metadata.deliveryConfirmed, false);
  assert.equal(result.dispatch.metadata.providerDeliveryRequired, true);
  assert.equal(result.dispatch.metadata.operationalDeliveryReady, false);
  assert.equal(result.dispatch.metadata.deliveryReadinessReason, "PROVIDER_STILL_QUEUED");
  assert.equal(result.dispatch.metadata.lastStatusPoll.rawResponse.bodySummary.hasMultipartMixed, true);
  assert.equal(result.dispatch.metadata.lastStatusPoll.rawResponse.bodySummary.hasAttachmentDisposition, true);
  assert.equal(result.dispatch.metadata.lastStatusPoll.rawResponse.bodySummary.containsBase64Payload, true);
});

test("EmailDispatchStatusService registra pendencia quando providerMessageId nao existe", async () => {
  const prisma = createBasePrismaMock();
  prisma.emailDispatch.findFirst = async () => ({
    id: "dispatch-1",
    tenantId: "tenant-1",
    workspaceId: "workspace-1",
    clientId: "client-1",
    consultationId: "consultation-1",
    providerId: "provider-1",
    clientProviderAccountId: "provider-account-1",
    correlationId: "corr-1",
    channel: "EMAIL",
    templateKey: "municipal_debts_found",
    subject: "Assunto",
    bodyText: "Body",
    bodyHtml: null,
    fromEmail: "origem@teste.com",
    toEmails: ["cliente@real.com"],
    ccEmails: [],
    bccEmails: [],
    headers: {},
    status: "ACCEPTED",
    providerName: "locaweb",
    providerMessageId: null,
    providerLocation: null,
    providerHttpStatus: 201,
    scheduledFor: null,
    requestedAt: new Date("2026-06-03T10:00:00.000Z"),
    dispatchedAt: new Date("2026-06-03T10:01:00.000Z"),
    acceptedAt: new Date("2026-06-03T10:01:01.000Z"),
    failedAt: null,
    lastStatusCheckAt: null,
    lastErrorCode: null,
    lastErrorMessage: null,
    metadata: null,
    createdAt: new Date("2026-06-03T10:00:00.000Z"),
    updatedAt: new Date("2026-06-03T10:01:01.000Z")
  });

  let providerStatusCalled = false;
  const service = new EmailDispatchStatusService(
    prisma,
    {
      async createMany(emailDispatchId, source, events) {
        return events.map((event, index) => ({
          id: `event-${index + 1}`,
          emailDispatchId,
          providerMessageId: event.providerMessageId ?? null,
          eventType: event.eventType,
          eventAt: new Date("2026-06-03T10:02:00.000Z"),
          source,
          payload: event.payload ?? null,
          createdAt: new Date("2026-06-03T10:02:00.000Z")
        }));
      }
    },
    {
      async getMessageStatus() {
        providerStatusCalled = true;
        throw new Error("nao deveria consultar provider");
      }
    }
  );

  const result = await service.pollStatus({
    dispatchId: "dispatch-1",
    tenantId: "tenant-1",
    workspaceId: "workspace-1"
  });

  assert.equal(providerStatusCalled, false);
  assert.equal(result.providerMessageId, null);
  assert.equal(result.providerStatus, null);
  assert.equal(result.statusAvailable, false);
  assert.ok(result.events.some((event) => event.eventType === "STATUS_POLLED"));
});

test("EmailAutoDispatchService nao cria dispatch quando automacao esta desligada", async () => {
  const previous = {
    enabled: process.env.EMAIL_AUTO_DISPATCH_ENABLED,
    sendEnabled: process.env.EMAIL_AUTO_DISPATCH_SEND_ENABLED,
    template: process.env.EMAIL_AUTO_DISPATCH_TEMPLATE,
    testMode: process.env.EMAIL_TEST_MODE,
    testRecipient: process.env.EMAIL_TEST_RECIPIENT
  };
  process.env.EMAIL_AUTO_DISPATCH_ENABLED = "false";
  process.env.EMAIL_AUTO_DISPATCH_SEND_ENABLED = "false";
  process.env.EMAIL_AUTO_DISPATCH_TEMPLATE = "municipal_debts_found";
  process.env.EMAIL_TEST_MODE = "true";
  process.env.EMAIL_TEST_RECIPIENT = "matheus.santos@imobi.tech";

  const prisma = createBasePrismaMock();
  prisma.consultation.findFirst = async () => ({
    id: "consultation-1",
    tenantId: "tenant-1",
    workspaceId: "workspace-1",
    providerId: "provider-1",
    correlationId: "corr-1",
    municipalRegistration: "45282371",
    status: "SUCCESS",
    provider: { id: "provider-1", code: "aparecida", name: "Aparecida" },
    normalizedDebts: [{ id: "debt-1" }]
  });

  const service = new EmailAutoDispatchService(
    prisma,
    { async createDryRun() { throw new Error("nao deveria criar dispatch"); } },
    { async send() { throw new Error("nao deveria enviar"); } },
    { async pollStatus() { throw new Error("nao deveria consultar status"); } },
    { async createMany() { return []; } },
    new EmailAutoDispatchConfigService()
  );

  try {
    const result = await service.handleConsultationCompleted({
      consultationId: "consultation-1",
      tenantId: "tenant-1",
      workspaceId: "workspace-1",
      correlationId: "corr-1"
    });

    assert.equal(result.created, false);
    assert.equal(result.skipped, true);
    assert.equal(result.reason, "AUTO_DISPATCH_DISABLED");
  } finally {
    process.env.EMAIL_AUTO_DISPATCH_ENABLED = previous.enabled;
    process.env.EMAIL_AUTO_DISPATCH_SEND_ENABLED = previous.sendEnabled;
    process.env.EMAIL_AUTO_DISPATCH_TEMPLATE = previous.template;
    process.env.EMAIL_TEST_MODE = previous.testMode;
    process.env.EMAIL_TEST_RECIPIENT = previous.testRecipient;
  }
});

test("EmailAutoDispatchService bloqueia consulta sem debitos ou sem sucesso", async () => {
  const previous = {
    enabled: process.env.EMAIL_AUTO_DISPATCH_ENABLED,
    sendEnabled: process.env.EMAIL_AUTO_DISPATCH_SEND_ENABLED,
    template: process.env.EMAIL_AUTO_DISPATCH_TEMPLATE,
    testMode: process.env.EMAIL_TEST_MODE,
    testRecipient: process.env.EMAIL_TEST_RECIPIENT
  };
  process.env.EMAIL_AUTO_DISPATCH_ENABLED = "true";
  process.env.EMAIL_AUTO_DISPATCH_SEND_ENABLED = "false";
  process.env.EMAIL_AUTO_DISPATCH_TEMPLATE = "municipal_debts_found";
  process.env.EMAIL_TEST_MODE = "true";
  process.env.EMAIL_TEST_RECIPIENT = "matheus.santos@imobi.tech";

  const prisma = createBasePrismaMock();
  const service = new EmailAutoDispatchService(
    prisma,
    { async createDryRun() { throw new Error("nao deveria criar dispatch"); } },
    { async send() { throw new Error("nao deveria enviar"); } },
    { async pollStatus() { throw new Error("nao deveria consultar status"); } },
    { async createMany() { return []; } },
    new EmailAutoDispatchConfigService()
  );

  try {
    prisma.consultation.findFirst = async () => ({
      id: "consultation-1",
      tenantId: "tenant-1",
      workspaceId: "workspace-1",
      providerId: "provider-1",
      correlationId: "corr-1",
      municipalRegistration: "45282371",
      status: "FAILED",
      provider: { id: "provider-1", code: "aparecida", name: "Aparecida" },
      normalizedDebts: [{ id: "debt-1" }]
    });

    const notSuccess = await service.handleConsultationCompleted({
      consultationId: "consultation-1",
      tenantId: "tenant-1",
      workspaceId: "workspace-1",
      correlationId: "corr-1"
    });
    assert.equal(notSuccess.reason, "CONSULTATION_NOT_SUCCESS");

    prisma.consultation.findFirst = async () => ({
      id: "consultation-1",
      tenantId: "tenant-1",
      workspaceId: "workspace-1",
      providerId: "provider-1",
      correlationId: "corr-1",
      municipalRegistration: "45282371",
      status: "SUCCESS",
      provider: { id: "provider-1", code: "aparecida", name: "Aparecida" },
      normalizedDebts: []
    });

    const noDebts = await service.handleConsultationCompleted({
      consultationId: "consultation-1",
      tenantId: "tenant-1",
      workspaceId: "workspace-1",
      correlationId: "corr-1"
    });
    assert.equal(noDebts.reason, "CONSULTATION_WITHOUT_DEBTS");
  } finally {
    process.env.EMAIL_AUTO_DISPATCH_ENABLED = previous.enabled;
    process.env.EMAIL_AUTO_DISPATCH_SEND_ENABLED = previous.sendEnabled;
    process.env.EMAIL_AUTO_DISPATCH_TEMPLATE = previous.template;
    process.env.EMAIL_TEST_MODE = previous.testMode;
    process.env.EMAIL_TEST_RECIPIENT = previous.testRecipient;
  }
});

test("EmailAutoDispatchService exige vinculo e contato ativo antes de criar dispatch", async () => {
  const previous = {
    enabled: process.env.EMAIL_AUTO_DISPATCH_ENABLED,
    sendEnabled: process.env.EMAIL_AUTO_DISPATCH_SEND_ENABLED,
    template: process.env.EMAIL_AUTO_DISPATCH_TEMPLATE,
    testMode: process.env.EMAIL_TEST_MODE,
    testRecipient: process.env.EMAIL_TEST_RECIPIENT
  };
  process.env.EMAIL_AUTO_DISPATCH_ENABLED = "true";
  process.env.EMAIL_AUTO_DISPATCH_SEND_ENABLED = "false";
  process.env.EMAIL_AUTO_DISPATCH_TEMPLATE = "municipal_debts_found";
  process.env.EMAIL_TEST_MODE = "true";
  process.env.EMAIL_TEST_RECIPIENT = "matheus.santos@imobi.tech";

  const prisma = createBasePrismaMock();
  prisma.consultation.findFirst = async () => ({
    id: "consultation-1",
    tenantId: "tenant-1",
    workspaceId: "workspace-1",
    providerId: "provider-1",
    correlationId: "corr-1",
    municipalRegistration: "45282371",
    status: "SUCCESS",
    provider: { id: "provider-1", code: "aparecida", name: "Aparecida" },
    normalizedDebts: [{ id: "debt-1" }]
  });

  const service = new EmailAutoDispatchService(
    prisma,
    { async createDryRun() { throw new Error("nao deveria criar dispatch"); } },
    { async send() { throw new Error("nao deveria enviar"); } },
    { async pollStatus() { throw new Error("nao deveria consultar status"); } },
    { async createMany() { return []; } },
    new EmailAutoDispatchConfigService()
  );

  try {
    prisma.clientProviderAccount.findFirst = async () => null;
    prisma.clientProviderAccount.findMany = async () => [];
    const noAccount = await service.handleConsultationCompleted({
      consultationId: "consultation-1",
      tenantId: "tenant-1",
      workspaceId: "workspace-1",
      correlationId: "corr-1"
    });
    assert.equal(noAccount.reason, "CLIENT_PROVIDER_ACCOUNT_NOT_FOUND");

    prisma.clientProviderAccount.findFirst = async () => ({
      id: "provider-account-1",
      clientId: "client-1",
      client: {
        id: "client-1",
        status: "ACTIVE",
        contacts: []
      }
    });

    const noContact = await service.handleConsultationCompleted({
      consultationId: "consultation-1",
      tenantId: "tenant-1",
      workspaceId: "workspace-1",
      correlationId: "corr-1"
    });
    assert.equal(noContact.reason, "CLIENT_CONTACT_NOT_FOUND");
  } finally {
    process.env.EMAIL_AUTO_DISPATCH_ENABLED = previous.enabled;
    process.env.EMAIL_AUTO_DISPATCH_SEND_ENABLED = previous.sendEnabled;
    process.env.EMAIL_AUTO_DISPATCH_TEMPLATE = previous.template;
    process.env.EMAIL_TEST_MODE = previous.testMode;
    process.env.EMAIL_TEST_RECIPIENT = previous.testRecipient;
  }
});

test("EmailAutoDispatchService bloqueia duplicidade e nao cria segundo dispatch", async () => {
  const previous = {
    enabled: process.env.EMAIL_AUTO_DISPATCH_ENABLED,
    sendEnabled: process.env.EMAIL_AUTO_DISPATCH_SEND_ENABLED,
    template: process.env.EMAIL_AUTO_DISPATCH_TEMPLATE,
    testMode: process.env.EMAIL_TEST_MODE,
    testRecipient: process.env.EMAIL_TEST_RECIPIENT
  };
  process.env.EMAIL_AUTO_DISPATCH_ENABLED = "true";
  process.env.EMAIL_AUTO_DISPATCH_SEND_ENABLED = "false";
  process.env.EMAIL_AUTO_DISPATCH_TEMPLATE = "municipal_debts_found";
  process.env.EMAIL_TEST_MODE = "true";
  process.env.EMAIL_TEST_RECIPIENT = "matheus.santos@imobi.tech";

  let createDryRunCalled = false;
  let duplicateLifecyclePersisted = false;
  const prisma = createBasePrismaMock();
  prisma.consultation.findFirst = async () => ({
    id: "consultation-1",
    tenantId: "tenant-1",
    workspaceId: "workspace-1",
    providerId: "provider-1",
    correlationId: "corr-1",
    municipalRegistration: "45282371",
    status: "SUCCESS",
    provider: { id: "provider-1", code: "aparecida", name: "Aparecida" },
    normalizedDebts: [{ id: "debt-1" }]
  });
  prisma.clientProviderAccount.findFirst = async () => ({
    id: "provider-account-1",
    clientId: "client-1",
    client: {
      id: "client-1",
      status: "ACTIVE",
      contacts: [
        {
          id: "contact-1",
          email: "financeiro@cliente.com",
          name: "Financeiro",
          role: "FINANCE",
          isPrimary: true,
          isBilling: true
        }
      ]
    }
  });
  prisma.emailDispatch.findFirst = async () => ({
    id: "dispatch-1",
    clientId: "client-1",
    consultationId: "consultation-1",
    status: "ACCEPTED",
    templateKey: "municipal_debts_found",
    providerMessageId: "msg-1",
    providerHttpStatus: 201,
    events: []
  });

  const service = new EmailAutoDispatchService(
    prisma,
    {
      async createDryRun() {
        createDryRunCalled = true;
        throw new Error("nao deveria criar dispatch duplicado");
      }
    },
    { async send() { throw new Error("nao deveria enviar"); } },
    { async pollStatus() { throw new Error("nao deveria consultar status"); } },
    {
      async createMany(_emailDispatchId, _source, events) {
        duplicateLifecyclePersisted = events.some(
          (event) => event.payload?.autoDispatchLifecycle === "AUTO_DISPATCH_SKIPPED"
        );
        return [];
      }
    },
    new EmailAutoDispatchConfigService()
  );

  try {
    const result = await service.handleConsultationCompleted({
      consultationId: "consultation-1",
      tenantId: "tenant-1",
      workspaceId: "workspace-1",
      correlationId: "corr-1"
    });

    assert.equal(result.created, false);
    assert.equal(result.skipped, true);
    assert.equal(result.reason, "AUTO_DISPATCH_SKIPPED_DUPLICATE");
    assert.equal(createDryRunCalled, false);
    assert.equal(duplicateLifecyclePersisted, true);
  } finally {
    process.env.EMAIL_AUTO_DISPATCH_ENABLED = previous.enabled;
    process.env.EMAIL_AUTO_DISPATCH_SEND_ENABLED = previous.sendEnabled;
    process.env.EMAIL_AUTO_DISPATCH_TEMPLATE = previous.template;
    process.env.EMAIL_TEST_MODE = previous.testMode;
    process.env.EMAIL_TEST_RECIPIENT = previous.testRecipient;
  }
});

test("EmailAutoDispatchService cria dispatch com send desligado e preserva test mode", async () => {
  const previous = {
    enabled: process.env.EMAIL_AUTO_DISPATCH_ENABLED,
    sendEnabled: process.env.EMAIL_AUTO_DISPATCH_SEND_ENABLED,
    template: process.env.EMAIL_AUTO_DISPATCH_TEMPLATE,
    testMode: process.env.EMAIL_TEST_MODE,
    testRecipient: process.env.EMAIL_TEST_RECIPIENT
  };
  process.env.EMAIL_AUTO_DISPATCH_ENABLED = "true";
  process.env.EMAIL_AUTO_DISPATCH_SEND_ENABLED = "false";
  process.env.EMAIL_AUTO_DISPATCH_TEMPLATE = "municipal_debts_found";
  process.env.EMAIL_TEST_MODE = "true";
  process.env.EMAIL_TEST_RECIPIENT = "matheus.santos@imobi.tech";

  let createDryRunCalled = false;
  let sendCalled = false;
  const prisma = createBasePrismaMock();
  prisma.consultation.findFirst = async () => ({
    id: "consultation-1",
    tenantId: "tenant-1",
    workspaceId: "workspace-1",
    providerId: "provider-1",
    correlationId: "corr-1",
    municipalRegistration: "45282371",
    status: "SUCCESS",
    provider: { id: "provider-1", code: "aparecida", name: "Aparecida" },
    normalizedDebts: [{ id: "debt-1" }]
  });
  prisma.clientProviderAccount.findFirst = async () => ({
    id: "provider-account-1",
    clientId: "client-1",
    client: {
      id: "client-1",
      name: "Cliente Teste",
      document: "54067594000187",
      status: "ACTIVE",
      contacts: [
        {
          id: "contact-1",
          email: "financeiro@cliente.com",
          name: "Financeiro",
          role: "FINANCE",
          isPrimary: true,
          isBilling: true
        }
      ]
    }
  });
  prisma.emailDispatch.findFirst = async () => null;

  const service = new EmailAutoDispatchService(
    prisma,
    {
      async createDryRun() {
        createDryRunCalled = true;
        return {
          dispatch: {
            id: "dispatch-1",
            status: "READY",
            templateKey: "municipal_debts_found",
            providerMessageId: null
          },
          attachments: [],
          events: [{ id: "event-1", eventType: "DISPATCH_CREATED" }]
        };
      }
    },
    {
      async send() {
        sendCalled = true;
        throw new Error("nao deveria enviar");
      }
    },
    { async pollStatus() { throw new Error("nao deveria consultar status"); } },
    {
      async createMany(emailDispatchId, source, events) {
        return events.map((event, index) => ({
          id: `event-${index + 2}`,
          emailDispatchId,
          providerMessageId: null,
          eventType: event.eventType,
          eventAt: new Date("2026-06-03T10:00:00.000Z"),
          source,
          payload: event.payload ?? null,
          createdAt: new Date("2026-06-03T10:00:00.000Z")
        }));
      }
    },
    new EmailAutoDispatchConfigService()
  );

  try {
    const result = await service.handleConsultationCompleted({
      consultationId: "consultation-1",
      tenantId: "tenant-1",
      workspaceId: "workspace-1",
      correlationId: "corr-1"
    });

    assert.equal(createDryRunCalled, true);
    assert.equal(sendCalled, false);
    assert.equal(result.created, true);
    assert.equal(result.sent, false);
    assert.deepEqual(result.effectiveRecipient, ["matheus.santos@imobi.tech"]);
  } finally {
    process.env.EMAIL_AUTO_DISPATCH_ENABLED = previous.enabled;
    process.env.EMAIL_AUTO_DISPATCH_SEND_ENABLED = previous.sendEnabled;
    process.env.EMAIL_AUTO_DISPATCH_TEMPLATE = previous.template;
    process.env.EMAIL_TEST_MODE = previous.testMode;
    process.env.EMAIL_TEST_RECIPIENT = previous.testRecipient;
  }
});

test("EmailAutoDispatchService em simulacao de dry-run nao cria dispatch real nem chama provider", async () => {
  let createDryRunCalled = false;
  let simulateDryRunCalled = false;
  let senderCalled = false;

  const service = new EmailAutoDispatchService(
    {
      consultation: {
        findFirst: async () => ({
          id: "consultation-1",
          tenantId: "tenant-1",
          workspaceId: "workspace-1",
          providerId: "provider-1",
          municipalRegistration: "45282371",
          status: "SUCCESS",
          correlationId: "corr-1",
          provider: { id: "provider-1", code: "aparecida", name: "Aparecida de Goiania" },
          normalizedDebts: [{ id: "debt-1" }]
        })
      },
      clientProviderAccount: {
        findFirst: async () => ({
          id: "provider-account-1",
          clientId: "client-1",
          client: {
            id: "client-1",
            name: "Cliente Teste",
            document: "54999999000187",
            status: "ACTIVE",
            processingBlocked: false,
            isTest: false,
            contacts: [{ id: "contact-1", email: "financeiro@cliente.com", isPrimary: true, isBilling: true, isActive: true }]
          }
        })
      },
      emailDispatch: { findFirst: async () => null }
    },
    {
      async createDryRun() {
        createDryRunCalled = true;
        throw new Error("nao deveria criar dispatch real");
      },
      async simulateDryRun() {
        simulateDryRunCalled = true;
        return {
          simulated: true,
          realEmailDispatchCreated: false,
          providerSubmissionAttempted: false,
          providerMessageId: null,
          attachmentCount: 1,
          attachmentPayloadValidated: true,
          attachmentDeliveryValidated: true
        };
      }
    },
    {
      async send() {
        senderCalled = true;
        throw new Error("nao deveria enviar");
      }
    },
    { async pollStatus() { return null; } },
    { async createMany() { return []; } },
    {
      isEnabled: () => true,
      isProviderAllowed: () => true,
      isTestModeEnabled: () => true,
      shouldSendOnlyWhenDebts: () => true,
      resolveTemplateKey: () => "municipal_debts_found",
      shouldAttachGuides: () => true,
      getTestRecipient: () => "matheus.santos@imobi.tech",
      snapshot: () => ({ testModeEnabled: true, testRecipient: "matheus.santos@imobi.tech" })
    }
  );

  const result = await service.handleConsultationCompleted({
    consultationId: "consultation-1",
    tenantId: "tenant-1",
    workspaceId: "workspace-1",
    correlationId: "corr-1",
    options: {
      requireAutomationEnabled: false,
      sendEnabledOverride: false,
      simulateOnly: true,
      trigger: "daily-batch"
    }
  });

  assert.equal(simulateDryRunCalled, true);
  assert.equal(createDryRunCalled, false);
  assert.equal(senderCalled, false);
  assert.equal(result.reason, "SIMULATED_EMAIL_DISPATCH");
  assert.equal(result.dispatch, null);
  assert.equal(result.simulation.providerMessageId, null);
});

test("EmailAutoDispatchService envia quando send esta ligado", async () => {
  const previous = {
    enabled: process.env.EMAIL_AUTO_DISPATCH_ENABLED,
    sendEnabled: process.env.EMAIL_AUTO_DISPATCH_SEND_ENABLED,
    template: process.env.EMAIL_AUTO_DISPATCH_TEMPLATE,
    testMode: process.env.EMAIL_TEST_MODE,
    testRecipient: process.env.EMAIL_TEST_RECIPIENT
  };
  process.env.EMAIL_AUTO_DISPATCH_ENABLED = "true";
  process.env.EMAIL_AUTO_DISPATCH_SEND_ENABLED = "true";
  process.env.EMAIL_AUTO_DISPATCH_TEMPLATE = "municipal_debts_found";
  process.env.EMAIL_TEST_MODE = "true";
  process.env.EMAIL_TEST_RECIPIENT = "matheus.santos@imobi.tech";

  let sendCalled = false;
  const prisma = createBasePrismaMock();
  prisma.consultation.findFirst = async () => ({
    id: "consultation-1",
    tenantId: "tenant-1",
    workspaceId: "workspace-1",
    providerId: "provider-1",
    correlationId: "corr-1",
    municipalRegistration: "45282371",
    status: "SUCCESS",
    provider: { id: "provider-1", code: "aparecida", name: "Aparecida" },
    normalizedDebts: [{ id: "debt-1" }]
  });
  prisma.clientProviderAccount.findFirst = async () => ({
    id: "provider-account-1",
    clientId: "client-1",
    client: {
      id: "client-1",
      name: "Cliente Teste",
      document: "54067594000187",
      status: "ACTIVE",
      contacts: [
        {
          id: "contact-1",
          email: "financeiro@cliente.com",
          name: "Financeiro",
          role: "FINANCE",
          isPrimary: true,
          isBilling: true
        }
      ]
    }
  });
  prisma.emailDispatch.findFirst = async () => null;

  const service = new EmailAutoDispatchService(
    prisma,
    {
      async createDryRun() {
        return {
          dispatch: {
            id: "dispatch-1",
            status: "READY",
            templateKey: "municipal_debts_found",
            providerMessageId: null
          },
          attachments: [],
          events: [{ id: "event-1", eventType: "DISPATCH_CREATED" }]
        };
      }
    },
    {
      async send() {
        sendCalled = true;
        return {
          dispatch: {
            id: "dispatch-1",
            status: "ACCEPTED",
            providerMessageId: "msg-1"
          },
          events: [{ id: "event-3", eventType: "PROVIDER_ACCEPTED" }],
          effectiveRecipients: ["matheus.santos@imobi.tech"]
        };
      }
    },
    { async pollStatus() { throw new Error("nao deveria consultar status"); } },
    {
      async createMany(emailDispatchId, source, events) {
        return events.map((event, index) => ({
          id: `event-${index + 2}`,
          emailDispatchId,
          providerMessageId: null,
          eventType: event.eventType,
          eventAt: new Date("2026-06-03T10:00:00.000Z"),
          source,
          payload: event.payload ?? null,
          createdAt: new Date("2026-06-03T10:00:00.000Z")
        }));
      }
    },
    new EmailAutoDispatchConfigService()
  );

  try {
    const result = await service.handleConsultationCompleted({
      consultationId: "consultation-1",
      tenantId: "tenant-1",
      workspaceId: "workspace-1",
      correlationId: "corr-1"
    });

    assert.equal(sendCalled, true);
    assert.equal(result.created, true);
    assert.equal(result.sent, true);
    assert.equal(result.dispatch.status, "ACCEPTED");
    assert.deepEqual(result.effectiveRecipient, ["matheus.santos@imobi.tech"]);
  } finally {
    process.env.EMAIL_AUTO_DISPATCH_ENABLED = previous.enabled;
    process.env.EMAIL_AUTO_DISPATCH_SEND_ENABLED = previous.sendEnabled;
    process.env.EMAIL_AUTO_DISPATCH_TEMPLATE = previous.template;
    process.env.EMAIL_TEST_MODE = previous.testMode;
    process.env.EMAIL_TEST_RECIPIENT = previous.testRecipient;
  }
});
