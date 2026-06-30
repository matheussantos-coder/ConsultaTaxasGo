const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
require("reflect-metadata/Reflect.js");
require("ts-node").register({
  transpileOnly: true,
  compilerOptions: {
    module: "commonjs",
    moduleResolution: "node",
    jsx: "react-jsx"
  }
});

const { BadRequestException } = require("../../apps/fiscal-gateway-api/node_modules/@nestjs/common");
const { EmailDispatchService } = require("../../apps/fiscal-gateway-api/src/modules/email/email-dispatch.service.ts");
const { DailyBatchService } = require("../../apps/fiscal-worker/src/services/daily-batch/daily-batch.service.ts");
const {
  maskDocument,
  maskEmail
} = require("../../apps/fiscal-admin/src/components/operation/operation-format.ts");

test("rota operacional de cliente existe", () => {
  const routePath = path.resolve(
    process.cwd(),
    "apps/fiscal-admin/src/app/(protected)/operacao/clientes/[id]/page.tsx"
  );
  assert.equal(fs.existsSync(routePath), true);
});

test("helpers de mascaramento ocultam CNPJ e e-mail", () => {
  assert.equal(maskDocument("78127871238814", "CNPJ"), "78.***.***/****-14");
  assert.equal(maskEmail("front-781278712388@imobi.tech"), "fr****************@imobi.tech");
});

test("EmailDispatchService bloqueia confirmacao manual sem recipientEffective", async () => {
  const service = new EmailDispatchService(
    {
      emailDispatch: {
        findFirst: async () => ({
          id: "dispatch-1",
          tenantId: "tenant-1",
          workspaceId: "workspace-1",
          clientId: "client-1",
          consultationId: null,
          providerId: null,
          clientProviderAccountId: null,
          correlationId: "corr-1",
          channel: "EMAIL",
          templateKey: "municipal_debts_found",
          subject: "Assunto",
          bodyText: "Body",
          bodyHtml: "<p>Body</p>",
          fromEmail: "qa@example.com",
          toEmails: ["qa@example.com"],
          ccEmails: [],
          bccEmails: [],
          headers: {},
          status: "ACCEPTED",
          providerName: "locaweb",
          providerMessageId: "84",
          providerLocation: null,
          providerHttpStatus: 202,
          scheduledFor: null,
          requestedAt: new Date(),
          dispatchedAt: new Date(),
          acceptedAt: new Date(),
          failedAt: null,
          lastStatusCheckAt: null,
          lastErrorCode: null,
          lastErrorMessage: null,
          metadata: {},
          createdAt: new Date(),
          updatedAt: new Date(),
          attachments: [],
          events: [],
          client: {
            id: "client-1",
            name: "Cliente",
            document: "78127871238814",
            documentType: "CNPJ"
          },
          consultation: null
        })
      }
    },
    {},
    {},
    {},
    {},
    {},
    { createMany: async () => [] },
    {}
  );

  await assert.rejects(
    () => service.manualConfirmation("dispatch-1", {
      inboxConfirmed: true,
      attachmentInboxConfirmed: true,
      pdfOpened: true,
      pdfCorrect: true,
      confirmedBy: "manual_user_confirmation",
      notes: "ok"
    }, {
      tenantId: "tenant-1",
      workspaceId: "workspace-1"
    }),
    BadRequestException
  );
});

test("EmailDispatchService persiste confirmacao manual e readiness operacional", async () => {
  const updates = [];
  const events = [];
  let currentMetadata = {
    recipientEffective: ["matheus.santos@imobi.tech"],
    recipientOriginal: ["cliente@real.com"],
    providerDeliveryStage: "PROVIDER_QUEUED",
    inboxConfirmed: false,
    attachmentInboxConfirmed: false,
    operationalDeliveryReady: false
  };
  const currentDispatch = {
    id: "dispatch-1",
    tenantId: "tenant-1",
    workspaceId: "workspace-1",
    clientId: "client-1",
    consultationId: null,
    providerId: null,
    clientProviderAccountId: null,
    correlationId: "corr-1",
    channel: "EMAIL",
    templateKey: "municipal_debts_found",
    subject: "Assunto",
    bodyText: "Body",
    bodyHtml: "<p>Body</p>",
    fromEmail: "qa@example.com",
    toEmails: ["qa@example.com"],
    ccEmails: [],
    bccEmails: [],
    headers: {},
    status: "ACCEPTED",
    providerName: "locaweb",
    providerMessageId: "84",
    providerLocation: null,
    providerHttpStatus: 202,
    scheduledFor: null,
    requestedAt: new Date(),
    dispatchedAt: new Date(),
    acceptedAt: new Date(),
    failedAt: null,
    lastStatusCheckAt: null,
    lastErrorCode: null,
    lastErrorMessage: null,
    metadata: currentMetadata,
    createdAt: new Date(),
    updatedAt: new Date(),
    attachments: [],
    events: [],
    client: {
      id: "client-1",
      name: "Cliente",
      document: "78127871238814",
      documentType: "CNPJ"
    },
    consultation: null
  };

  const prisma = {
    emailDispatch: {
      findFirst: async ({ where }) => {
        if (where.id !== "dispatch-1") {
          return null;
        }
        return {
          ...currentDispatch,
          metadata: currentMetadata
        };
      },
      update: async ({ data }) => {
        updates.push(data);
        currentMetadata = data.metadata;
        return {
          ...currentDispatch,
          metadata: currentMetadata,
          updatedAt: new Date()
        };
      }
    }
  };

  const service = new EmailDispatchService(
    prisma,
    {},
    {},
    {},
    {},
    {},
    {
      createMany: async (_id, _source, inputEvents) => {
        events.push(...inputEvents);
        return inputEvents.map((event, index) => ({
          id: `event-${index}`,
          emailDispatchId: "dispatch-1",
          providerMessageId: event.providerMessageId ?? null,
          eventType: event.eventType,
          eventAt: new Date(),
          source: "test",
          payload: event.payload ?? null,
          createdAt: new Date()
        }));
      }
    },
    {}
  );

  const result = await service.manualConfirmation("dispatch-1", {
    inboxConfirmed: true,
    attachmentInboxConfirmed: true,
    pdfOpened: true,
    pdfCorrect: true,
    confirmedBy: "manual_user_confirmation",
    notes: "E-mail recebido e PDF correto."
  }, {
    tenantId: "tenant-1",
    workspaceId: "workspace-1"
  });

  assert.equal(updates.length >= 1, true);
  assert.equal(events[0].eventType, "MANUAL_INBOX_CONFIRMED");
  assert.equal(result.dispatch.metadata.operationalDeliveryReady, true);
  assert.equal(result.dispatch.metadata.deliveryReadinessReason, "INBOX_AND_ATTACHMENT_CONFIRMED");
  assert.equal(result.dispatch.metadata.inboxConfirmed, true);
  assert.equal(result.dispatch.metadata.attachmentInboxConfirmed, true);
});

test("EmailDispatchService rejeita confirmacao positiva quando pdfSemanticValidation=false", async () => {
  const service = new EmailDispatchService(
    {
      emailDispatch: {
        findFirst: async () => ({
          id: "dispatch-semantic-block",
          tenantId: "tenant-1",
          workspaceId: "workspace-1",
          clientId: "client-1",
          consultationId: null,
          providerId: null,
          clientProviderAccountId: null,
          correlationId: "corr-1",
          channel: "EMAIL",
          templateKey: "municipal_debts_found",
          subject: "Assunto",
          bodyText: "Body",
          bodyHtml: "<p>Body</p>",
          fromEmail: "qa@example.com",
          toEmails: ["qa@example.com"],
          ccEmails: [],
          bccEmails: [],
          headers: {},
          status: "ACCEPTED",
          providerName: "locaweb",
          providerMessageId: "94",
          providerLocation: null,
          providerHttpStatus: 202,
          scheduledFor: null,
          requestedAt: new Date(),
          dispatchedAt: new Date(),
          acceptedAt: new Date(),
          failedAt: null,
          lastStatusCheckAt: null,
          lastErrorCode: null,
          lastErrorMessage: null,
          metadata: {
            recipientEffective: ["matheus.santos@imobi.tech"],
            pdfSemanticValidation: false,
            pdfSemanticValidationReason: "NON_FINAL_GUIDE_PDF_LISTA_DEBITOS"
          },
          createdAt: new Date(),
          updatedAt: new Date(),
          attachments: [],
          events: [],
          client: {
            id: "client-1",
            name: "Cliente",
            document: "78127871238814",
            documentType: "CNPJ"
          },
          consultation: null
        })
      }
    },
    {},
    {},
    {},
    {},
    {},
    { createMany: async () => [] },
    {}
  );

  await assert.rejects(
    () => service.manualConfirmation("dispatch-semantic-block", {
      inboxConfirmed: true,
      attachmentInboxConfirmed: true,
      pdfOpened: true,
      pdfCorrect: true,
      confirmedBy: "manual_user_confirmation",
      notes: "nao deveria aceitar"
    }, {
      tenantId: "tenant-1",
      workspaceId: "workspace-1"
    }),
    /MANUAL_CONFIRMATION_BLOCKED_BY_PDF_SEMANTIC_VALIDATION/
  );
});

test("EmailDispatchService registra rejeicao manual para PDF semantico incorreto", async () => {
  const events = [];
  let currentMetadata = {
    recipientEffective: ["matheus.santos@imobi.tech"],
    recipientOriginal: ["cliente@real.com"],
    providerDeliveryStage: "PROVIDER_SENT",
    inboxConfirmed: false,
    attachmentInboxConfirmed: false,
    operationalDeliveryReady: false
  };
  const currentDispatch = {
    id: "dispatch-rejected",
    tenantId: "tenant-1",
    workspaceId: "workspace-1",
    clientId: "client-1",
    consultationId: null,
    providerId: null,
    clientProviderAccountId: null,
    correlationId: "corr-1",
    channel: "EMAIL",
    templateKey: "municipal_debts_found",
    subject: "Assunto",
    bodyText: "Body",
    bodyHtml: "<p>Body</p>",
    fromEmail: "qa@example.com",
    toEmails: ["qa@example.com"],
    ccEmails: [],
    bccEmails: [],
    headers: {},
    status: "ACCEPTED",
    providerName: "locaweb",
    providerMessageId: "94",
    providerLocation: null,
    providerHttpStatus: 202,
    scheduledFor: null,
    requestedAt: new Date(),
    dispatchedAt: new Date(),
    acceptedAt: new Date(),
    failedAt: null,
    lastStatusCheckAt: null,
    lastErrorCode: null,
    lastErrorMessage: null,
    metadata: currentMetadata,
    createdAt: new Date(),
    updatedAt: new Date(),
    attachments: [],
    events: [],
    client: {
      id: "client-1",
      name: "Cliente",
      document: "78127871238814",
      documentType: "CNPJ"
    },
    consultation: null
  };

  const prisma = {
    emailDispatch: {
      findFirst: async () => ({
        ...currentDispatch,
        metadata: currentMetadata
      }),
      update: async ({ data }) => {
        currentMetadata = data.metadata;
        return {
          ...currentDispatch,
          metadata: currentMetadata,
          updatedAt: new Date()
        };
      }
    }
  };

  const service = new EmailDispatchService(
    prisma,
    {},
    {},
    {},
    {},
    {},
    {
      createMany: async (_id, _source, inputEvents) => {
        events.push(...inputEvents);
        return inputEvents.map((event, index) => ({
          id: `event-${index}`,
          emailDispatchId: "dispatch-rejected",
          providerMessageId: event.providerMessageId ?? null,
          eventType: event.eventType,
          eventAt: new Date(),
          source: "test",
          payload: event.payload ?? null,
          createdAt: new Date()
        }));
      }
    },
    {}
  );

  const result = await service.manualConfirmation("dispatch-rejected", {
    inboxConfirmed: true,
    attachmentInboxConfirmed: true,
    pdfOpened: true,
    pdfCorrect: false,
    confirmedBy: "manual_user_confirmation",
    notes: "PDF anexado corresponde a ListaDebitos."
  }, {
    tenantId: "tenant-1",
    workspaceId: "workspace-1"
  });

  assert.equal(events[0].eventType, "FAILED");
  assert.equal(events[0].payload.manualConfirmationOutcome, "REJECTED");
  assert.equal(result.dispatch.metadata.pdfSemanticValidation, false);
  assert.equal(result.dispatch.metadata.pdfSemanticValidationReason, "NON_FINAL_GUIDE_PDF_LISTA_DEBITOS");
  assert.equal(result.dispatch.metadata.manualConfirmationBlocked, true);
  assert.equal(result.dispatch.metadata.deliveryReadinessReason, "PDF_CONTENT_VALIDATION_FAILED");
  assert.equal(result.dispatch.metadata.operationalDeliveryReady, false);
});

test("DailyBatchService nao executa lote agendado quando DAILY_BATCH_ENABLED=false", async () => {
  const previous = process.env.DAILY_BATCH_ENABLED;
  process.env.DAILY_BATCH_ENABLED = "false";

  const service = new DailyBatchService(
    {},
    {},
    {},
    {},
    {},
    {},
    {},
    {},
    {}
  );

  service.writeSchedulerStatus = async () => undefined;
  const result = await service.run({ trigger: "scheduled", dryRun: false });

  assert.equal(result.skipped, true);
  assert.equal(result.reason, "DAILY_BATCH_DISABLED");

  process.env.DAILY_BATCH_ENABLED = previous;
});
