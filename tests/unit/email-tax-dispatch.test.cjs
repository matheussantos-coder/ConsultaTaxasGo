const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");

const { isValidPdf, validatePdfFile } = require("../../apps/fiscal-gateway-api/dist/modules/email/email-pdf.util.js");
const { TaxGuideAttachmentResolver } = require("../../apps/fiscal-gateway-api/dist/modules/email/tax-guide-attachment-resolver.service.js");
const { EmailTemplateService } = require("../../apps/fiscal-gateway-api/dist/modules/email/email-template.service.js");
const { EmailDispatchService } = require("../../apps/fiscal-gateway-api/dist/modules/email/email-dispatch.service.js");
const { EmailDispatchSenderService } = require("../../apps/fiscal-gateway-api/dist/modules/email/email-dispatch-sender.service.js");
const { EmailAttachmentDeliveryService } = require("../../apps/fiscal-gateway-api/dist/modules/email/email-attachment-delivery.service.js");
const { buildLocawebBody } = require("../../apps/fiscal-gateway-api/dist/modules/email/locaweb-mime-message.util.js");

async function makeTempDir() {
  return fs.mkdtemp(path.join(os.tmpdir(), "email-tax-"));
}

test("isValidPdf aceita PDF real e bloqueia HTML disfarcado", async () => {
  const tempDir = await makeTempDir();
  const pdfPath = path.join(tempDir, "real.pdf");
  const fakePdfPath = path.join(tempDir, "fake.pdf");

  await fs.writeFile(pdfPath, Buffer.from("%PDF-1.4\nfake pdf body"));
  await fs.writeFile(fakePdfPath, "<html>not pdf</html>", "utf8");

  assert.equal(isValidPdf(pdfPath), true);
  assert.equal(isValidPdf(fakePdfPath), false);
});

test("validatePdfFile bloqueia PDF de Goiania com sinais de tela intermediaria", async () => {
  const tempDir = await makeTempDir();
  const pdfPath = path.join(tempDir, "goiania-lista.pdf");

  await fs.writeFile(pdfPath, Buffer.from("%PDF-1.4\nListaDebitos Selecione um debito PortalTributos"));

  const validation = validatePdfFile(pdfPath, {
    providerCode: "goiania",
    metadata: {
      evidenceType: "PDF_CAPTURED",
      source: "html-to-pdf",
      finalUrl: "https://tributos.goiania.go.gov.br/PortalTributos/ListaDebitos",
      selectedDebt: {
        checked: false
      }
    }
  });

  assert.equal(validation.valid, false);
  assert.equal(validation.reason, "NON_FINAL_GUIDE_PDF");
});

test("TaxGuideAttachmentResolver resolve PDF valido de Aparecida em storage", async () => {
  const consultation = {
    id: "consultation-ap",
    provider: { code: "aparecida", name: "Aparecida de Goiania" },
    municipalRegistration: "45282371",
    evidences: [],
    pdfInterceptions: [],
    rawPayloads: []
  };
  const client = { document: "54.067.594/0001-87" };
  const debtId = "999991";
  const targetDir = path.resolve(process.cwd(), "storage", "guides", "aparecida", "2099-01-01", "54.xxx.xxx_xxxx-87", debtId);
  await fs.mkdir(targetDir, { recursive: true });
  await fs.writeFile(path.join(targetDir, "duam.pdf"), Buffer.from("%PDF-1.4\naparecida"));

  const resolver = new TaxGuideAttachmentResolver({});
  const result = await resolver.resolve({
    consultation,
    client,
    debts: [{ municipalIdentifier: debtId }],
    includeAttachments: true
  });

  assert.equal(result.attachments.length, 1);
  assert.equal(result.attachments[0].mimeType, "application/pdf");
  assert.equal(result.validations.some((item) => item.valid === true), true);
});

test("TaxGuideAttachmentResolver prioriza PDF_CAPTURED oficial de Aparecida", async () => {
  const tempDir = await makeTempDir();
  const pdfPath = path.join(tempDir, "aparecida-oficial.pdf");
  await fs.writeFile(pdfPath, Buffer.from("%PDF-1.4\naparecida oficial"));

  const resolver = new TaxGuideAttachmentResolver({});
  const result = await resolver.resolve({
    consultation: {
      id: "consultation-ap-oficial",
      provider: { code: "aparecida", name: "Aparecida de Goiania" },
      municipalRegistration: "3110122302",
      evidences: [
        {
          id: "evidence-ap-pdf",
          evidenceType: "PDF_CAPTURED",
          filePath: pdfPath,
          checksum: "sha-ap",
          mimeType: "application/pdf",
          metadata: { duam: 999888777 }
        }
      ],
      pdfInterceptions: [],
      rawPayloads: []
    },
    client: { document: "54.067.594/0001-87" },
    debts: [{ municipalIdentifier: "999888777" }],
    includeAttachments: true
  });

  assert.equal(result.attachments.length, 1);
  assert.equal(result.attachments[0].consultationEvidenceId, "evidence-ap-pdf");
  assert.equal(result.attachments[0].filePath, pdfPath);
});

test("TaxGuideAttachmentResolver mantem bloqueio de Aparecida com HTML sem PDF", async () => {
  const tempDir = await makeTempDir();
  const htmlPath = path.join(tempDir, "aparecida-wrapper.html");
  await fs.writeFile(htmlPath, "<html>viewer</html>", "utf8");

  const resolver = new TaxGuideAttachmentResolver({});
  const result = await resolver.resolve({
    consultation: {
      id: "consultation-ap-html",
      provider: { code: "aparecida", name: "Aparecida de Goiania" },
      municipalRegistration: "3110122302",
      evidences: [
        {
          id: "evidence-ap-html",
          evidenceType: "HTML_DUAM_CAPTURED",
          filePath: htmlPath,
          checksum: "sha-html",
          mimeType: "text/html",
          metadata: { duam: 999888776 }
        }
      ],
      pdfInterceptions: [],
      rawPayloads: []
    },
    client: { document: "54.067.594/0001-87" },
    debts: [{ municipalIdentifier: "999888776" }],
    includeAttachments: true
  });

  assert.equal(result.attachments.length, 0);
  assert.equal(result.validations.some((item) => item.reason === "MISSING_PDF"), true);
});

test("TaxGuideAttachmentResolver usa PDF de Goiania e nao anexa HTML", async () => {
  const tempDir = await makeTempDir();
  const pdfPath = path.join(tempDir, "goiania.pdf");
  const htmlPath = path.join(tempDir, "goiania.html");
  await fs.writeFile(pdfPath, Buffer.from("%PDF-1.4\ngoiania"));
  await fs.writeFile(htmlPath, "<html>duam</html>", "utf8");

  const resolver = new TaxGuideAttachmentResolver({});
  const result = await resolver.resolve({
    consultation: {
      id: "consultation-go",
      provider: { code: "goiania", name: "Goiania" },
      municipalRegistration: "5776686",
      evidences: [
        {
          id: "evidence-pdf",
          evidenceType: "PDF_CAPTURED",
          filePath: pdfPath,
          checksum: "sha",
          mimeType: "application/pdf",
          metadata: null
        },
        {
          id: "evidence-html",
          evidenceType: "HTML_DUAM_CAPTURED",
          filePath: htmlPath,
          checksum: "sha",
          mimeType: "text/html",
          metadata: null
        }
      ],
      pdfInterceptions: [],
      rawPayloads: []
    },
    client: { document: "54.067.594/0001-87" },
    debts: [{ municipalIdentifier: "5776686" }],
    includeAttachments: true
  });

  assert.equal(result.attachments.length >= 1, true);
  assert.equal(result.attachments.every((item) => item.filePath !== htmlPath), true);
  assert.equal(result.validations.some((item) => item.path === htmlPath && item.valid === false), true);
});

test("TaxGuideAttachmentResolver bloqueia PDF nao final de Goiania vindo da ListaDebitos", async () => {
  const tempDir = await makeTempDir();
  const pdfPath = path.join(tempDir, "goiania-lista.pdf");
  await fs.writeFile(pdfPath, Buffer.from("%PDF-1.4\nListaDebitos Selecione um debito PortalTributos"));

  const resolver = new TaxGuideAttachmentResolver({});
  const result = await resolver.resolve({
    consultation: {
      id: "consultation-go-invalid",
      provider: { code: "goiania", name: "Goiania" },
      municipalRegistration: "5776686",
      evidences: [
        {
          id: "evidence-pdf-invalid",
          evidenceType: "PDF_CAPTURED",
          filePath: pdfPath,
          checksum: "sha-invalid",
          mimeType: "application/pdf",
          metadata: {
            source: "html-to-pdf",
            finalUrl: "https://tributos.goiania.go.gov.br/PortalTributos/ListaDebitos",
            selectedDebt: {
              checked: false
            }
          }
        }
      ],
      pdfInterceptions: [],
      rawPayloads: []
    },
    client: { document: "54.067.594/0001-87" },
    debts: [{ municipalIdentifier: "5776686" }],
    includeAttachments: true
  });

  assert.equal(result.attachments.length, 0);
  assert.equal(result.validations.some((item) => item.reason === "NON_FINAL_GUIDE_PDF"), true);
});

test("TaxGuideAttachmentResolver aceita PDF operacional de Goiania com chave final", async () => {
  const tempDir = await makeTempDir();
  const pdfPath = path.join(tempDir, "goiania-final.pdf");
  await fs.writeFile(pdfPath, Buffer.from("%PDF-1.4\nDocumento de arrecadacao DUAM"));

  const resolver = new TaxGuideAttachmentResolver({});
  const result = await resolver.resolve({
    consultation: {
      id: "consultation-go-valid",
      provider: { code: "goiania", name: "Goiania" },
      municipalRegistration: "5211476",
      evidences: [
        {
          id: "evidence-pdf-valid",
          evidenceType: "PDF_CAPTURED",
          filePath: pdfPath,
          checksum: "sha-valid",
          mimeType: "application/pdf",
          metadata: {
            source: "html-to-pdf",
            finalUrl: "https://www11.goiania.go.gov.br/sistemas/scarr/asp/scarr32010s2.asp?chave=0000000521147620260612211920260030",
            selectedDebt: {
              checked: true
            }
          }
        }
      ],
      pdfInterceptions: [],
      rawPayloads: []
    },
    client: { document: "54.067.594/0001-87" },
    debts: [{ municipalIdentifier: "5211476" }],
    includeAttachments: true
  });

  assert.equal(result.attachments.length, 1);
  assert.equal(result.validations.some((item) => item.valid === true), true);
});

test("EmailTemplateService renderiza resumo e tabela HTML", () => {
  const service = new EmailTemplateService({});
  const rendered = service.renderMunicipalDebtsFoundFromPayload({
    templateKey: "municipal_debts_found",
    testModeEnabled: true,
    payload: {
      providerCode: "aparecida",
      municipalityName: "Aparecida de Goiania",
      taxpayerName: "Cliente Teste",
      documentMasked: "54.***.***/****-87",
      consultationId: "consultation-1",
      generatedAt: "2026-06-11T12:00:00.000Z",
      totalAmount: 1200.5,
      attachments: [
        {
          filename: "duam.pdf",
          path: "storage/guides/aparecida/duam.pdf",
          contentType: "application/pdf",
          providerCode: "aparecida",
          source: "existing-guide"
        }
      ],
      debts: [
        {
          providerCode: "aparecida",
          municipalityName: "Aparecida de Goiania",
          debtType: "ISS",
          year: 2026,
          installment: 1,
          dueDate: "11/06/2026",
          amount: 1200.5,
          municipalIdentifier: "45282371"
        }
      ]
    }
  });

  assert.match(rendered.subject, /Taxas municipais encontradas/);
  assert.match(rendered.bodyText, /Quantidade de taxas: 1/);
  assert.match(rendered.bodyHtml, /Receita\/Tipo/);
  assert.match(rendered.bodyHtml, /ISS/);
});

test("EmailTemplateService renderiza link seguro quando o modo de entrega e body-only", () => {
  const service = new EmailTemplateService({});
  const rendered = service.renderMunicipalDebtsFoundFromPayload({
    templateKey: "municipal_debts_found",
    testModeEnabled: true,
    payload: {
      providerCode: "goiania",
      municipalityName: "Goiania",
      taxpayerName: "Cliente Teste",
      documentMasked: "54.***.***/****-87",
      consultationId: "consultation-1",
      generatedAt: "2026-06-11T12:00:00.000Z",
      totalAmount: 49.55,
      attachmentDeliveryMode: "secure-link",
      attachmentDeliveryValidated: true,
      attachments: [
        {
          filename: "duam.pdf",
          path: "storage/evidences/goiania/duam.pdf",
          contentType: "application/pdf",
          providerCode: "goiania",
          source: "existing-guide",
          downloadUrl: "https://api.example.com/api/v1/email-dispatches/download/token-1"
        }
      ],
      debts: [
        {
          providerCode: "goiania",
          municipalityName: "Goiania",
          debtType: "ISS",
          year: 2026,
          installment: 1,
          dueDate: "11/06/2026",
          amount: 49.55,
          municipalIdentifier: "5211476"
        }
      ]
    }
  });

  assert.match(rendered.bodyText, /link seguro/i);
  assert.match(rendered.bodyText, /token-1/);
});

test("EmailTemplateService usa template padrao backend quando custom esta desativado", async () => {
  const previous = process.env.EMAIL_USE_CUSTOM_TEMPLATE;
  process.env.EMAIL_USE_CUSTOM_TEMPLATE = "false";

  const service = new EmailTemplateService({
    emailTemplate: {
      findFirst: async () => ({
        id: "template-1",
        key: "municipal_debts_found",
        name: "Template custom",
        subject: "Custom {{cidade}}",
        greeting: "Ola custom",
        body: "Corpo custom",
        signature: "Assinatura custom",
        isActive: true,
        updatedAt: new Date("2026-06-15T12:00:00.000Z")
      })
    }
  });

  const rendered = await service.renderOperationTemplateFromPayload({
    templateKey: "municipal_debts_found",
    tenantId: "tenant-1",
    workspaceId: "workspace-1",
    testModeEnabled: true,
    payload: {
      providerCode: "goiania",
      municipalityName: "Goiania",
      taxpayerName: "Cliente Teste",
      documentMasked: "54.***.***/****-87",
      consultationId: "consultation-1",
      generatedAt: "2026-06-11T12:00:00.000Z",
      totalAmount: 305.42,
      attachments: [
        {
          filename: "guia.pdf",
          path: "storage/evidences/goiania/guia.pdf",
          contentType: "application/pdf",
          providerCode: "goiania",
          source: "existing-guide"
        }
      ],
      debts: [
        {
          providerCode: "goiania",
          municipalityName: "Goiania",
          debtType: "ISS",
          year: 2026,
          installment: 1,
          dueDate: "11/06/2026",
          amount: 305.42,
          municipalIdentifier: "7076622",
          registration: "7076622"
        }
      ],
      attachmentDeliveryMode: "attachment",
      attachmentDeliveryValidated: true
    }
  });

  assert.equal(rendered.metadata.templateMode, "backend-default");
  assert.match(rendered.subject, /Taxas municipais disponiveis - Goiania/);
  assert.match(rendered.bodyText, /Identificamos taxas municipais vinculadas ao seu cadastro junto à Prefeitura de Goiania/);
  assert.match(rendered.bodyText, /Caso tenha duvidas ou queira entender melhor as taxas encontradas/);
  assert.match(rendered.bodyText, /https:\/\/wa\.me\/556295126250/);
  assert.match(rendered.bodyHtml, /Falar com o suporte no WhatsApp/);
  assert.match(rendered.bodyHtml, /href="https:\/\/wa\.me\/556295126250/);

  process.env.EMAIL_USE_CUSTOM_TEMPLATE = previous;
});

test("EmailTemplateService usa template padrao backend quando custom esta invalido", async () => {
  const previous = process.env.EMAIL_USE_CUSTOM_TEMPLATE;
  process.env.EMAIL_USE_CUSTOM_TEMPLATE = "true";

  const service = new EmailTemplateService({
    emailTemplate: {
      findFirst: async () => ({
        id: "template-1",
        key: "municipal_debts_found",
        name: "Template custom",
        subject: "",
        greeting: "Ola custom",
        body: "",
        signature: "Assinatura custom",
        isActive: true,
        updatedAt: new Date("2026-06-15T12:00:00.000Z")
      })
    }
  });

  const rendered = await service.renderOperationTemplateFromPayload({
    templateKey: "municipal_debts_found",
    tenantId: "tenant-1",
    workspaceId: "workspace-1",
    testModeEnabled: true,
    payload: {
      providerCode: "goiania",
      municipalityName: "Goiania",
      taxpayerName: "Cliente Teste",
      documentMasked: "54.***.***/****-87",
      consultationId: "consultation-1",
      generatedAt: "2026-06-11T12:00:00.000Z",
      totalAmount: 305.42,
      attachments: [],
      debts: [
        {
          providerCode: "goiania",
          municipalityName: "Goiania",
          debtType: "ISS",
          year: 2026,
          installment: 1,
          dueDate: "11/06/2026",
          amount: 305.42,
          municipalIdentifier: "7076622",
          registration: "7076622"
        }
      ]
    }
  });

  assert.equal(rendered.metadata.templateMode, "backend-default");
  assert.match(rendered.subject, /Taxas municipais disponiveis - Goiania/);

  process.env.EMAIL_USE_CUSTOM_TEMPLATE = previous;
});

test("EmailDispatchService bloqueia envio quando PDF e obrigatorio mas ausente", async () => {
  const previous = process.env.EMAIL_REQUIRE_PDF_ATTACHMENT;
  process.env.EMAIL_REQUIRE_PDF_ATTACHMENT = "true";

  const prisma = {
    consultation: {
      findFirst: async () => ({
        id: "consultation-1",
        tenantId: "tenant-1",
        workspaceId: "workspace-1",
        providerId: "provider-1",
        requestedAt: new Date("2026-06-11T12:00:00.000Z"),
        municipalRegistration: "45282371",
        provider: { code: "aparecida", name: "Aparecida de Goiania" },
        normalizedDebts: [
          {
            debtType: "ISS",
            debtYear: 2026,
            debtReference: "REF-1",
            totalAmount: 500,
            dueDate: new Date("2026-06-11T00:00:00.000Z"),
            externalId: null,
            metadata: {}
          }
        ],
        evidences: [],
        pdfInterceptions: [],
        rawPayloads: []
      })
    },
    client: {
      findFirst: async () => ({
        id: "client-1",
        name: "Cliente Teste",
        document: "54067594000187",
        status: "ACTIVE",
        processingBlocked: false,
        isTest: false
      })
    },
    clientProviderAccount: {
      findFirst: async () => ({ id: "provider-account-1" })
    },
    emailDispatch: {
      create: async () => {
        throw new Error("nao deveria criar dispatch");
      }
    },
    emailAttachment: { create: async () => null },
    emailEvent: { createMany: async () => ({ count: 0 }) }
  };

  const service = new EmailDispatchService(
    prisma,
    { ensureClient: async () => ({ id: "client-1" }) },
    { resolve: async () => ({ toEmails: ["cliente@real.com"], ccEmails: [], bccEmails: [], metadata: {}, primaryContactId: "contact-1" }) },
    new EmailTemplateService({}),
    { resolve: async () => ({ attachments: [], validations: [] }) },
    { buildDeliveryPlan: () => ({ blockingReason: null, deliveryMode: "unavailable", deliveryValidated: false, secureLinks: [], secureLinkDeliveryAvailable: false, secureLinkExternallyReachable: false }) },
    { createMany: async () => [] },
    {
      shouldSendOnlyWhenDebts: () => true,
      requirePdfAttachment: () => true,
      isTestModeEnabled: () => true,
      getTestRecipient: () => "teste@example.com",
      isProviderDeliveryRequired: () => true
    }
  );

  await assert.rejects(
    () => service.createDryRun({
      clientId: "client-1",
      consultationId: "consultation-1",
      templateKey: "municipal_debts_found",
      includeAttachments: true
    }, {
      tenantId: "tenant-1",
      workspaceId: "workspace-1",
      correlationId: "corr-1"
    }),
    /BLOCKED_MISSING_PDF_ATTACHMENT/
  );

  process.env.EMAIL_REQUIRE_PDF_ATTACHMENT = previous;
});

test("EmailDispatchService mantem bloqueio de Aparecida com multiplos debitos sem PDF oficial", async () => {
  const previous = process.env.EMAIL_REQUIRE_PDF_ATTACHMENT;
  process.env.EMAIL_REQUIRE_PDF_ATTACHMENT = "true";

  const prisma = {
    consultation: {
      findFirst: async () => ({
        id: "consultation-ap-multi",
        tenantId: "tenant-1",
        workspaceId: "workspace-1",
        providerId: "provider-ap",
        requestedAt: new Date("2026-06-18T12:00:00.000Z"),
        municipalRegistration: "54067594000187",
        provider: { code: "aparecida", name: "Aparecida de Goiania" },
        normalizedDebts: [
          {
            debtType: "ISS",
            debtYear: 2026,
            debtReference: "REF-1",
            totalAmount: 500,
            dueDate: new Date("2026-06-18T00:00:00.000Z"),
            externalId: null,
            metadata: {}
          },
          {
            debtType: "ISS",
            debtYear: 2026,
            debtReference: "REF-2",
            totalAmount: 300,
            dueDate: new Date("2026-06-20T00:00:00.000Z"),
            externalId: null,
            metadata: {}
          }
        ],
        evidences: [],
        pdfInterceptions: [],
        rawPayloads: []
      })
    },
    client: {
      findFirst: async () => ({
        id: "client-1",
        name: "Cliente Teste",
        document: "54067594000187",
        status: "ACTIVE",
        processingBlocked: false,
        isTest: false
      })
    },
    clientProviderAccount: {
      findFirst: async () => ({ id: "provider-account-1" })
    },
    emailDispatch: {
      create: async () => {
        throw new Error("nao deveria criar dispatch");
      }
    },
    emailAttachment: { create: async () => null },
    emailEvent: { createMany: async () => ({ count: 0 }) }
  };

  const service = new EmailDispatchService(
    prisma,
    { ensureClient: async () => ({ id: "client-1" }) },
    { resolve: async () => ({ toEmails: ["cliente@real.com"], ccEmails: [], bccEmails: [], metadata: {}, primaryContactId: "contact-1" }) },
    new EmailTemplateService({}),
    { resolve: async () => ({ attachments: [], validations: [] }) },
    { buildDeliveryPlan: () => ({ blockingReason: null, deliveryMode: "unavailable", deliveryValidated: false, secureLinks: [], secureLinkDeliveryAvailable: false, secureLinkExternallyReachable: false }) },
    { createMany: async () => [] },
    {
      shouldSendOnlyWhenDebts: () => true,
      requirePdfAttachment: () => true,
      isTestModeEnabled: () => true,
      getTestRecipient: () => "teste@example.com",
      isProviderDeliveryRequired: () => true
    }
  );

  await assert.rejects(
    () => service.createDryRun({
      clientId: "client-1",
      consultationId: "consultation-ap-multi",
      templateKey: "municipal_debts_found",
      includeAttachments: true
    }, {
      tenantId: "tenant-1",
      workspaceId: "workspace-1",
      correlationId: "corr-ap-multi"
    }),
    /BLOCKED_MISSING_PDF_ATTACHMENT/
  );

  process.env.EMAIL_REQUIRE_PDF_ATTACHMENT = previous;
});

test("EmailDispatchService bloqueia envio quando PDF de Goiania e semanticamente nao final", async () => {
  const previous = process.env.EMAIL_REQUIRE_PDF_ATTACHMENT;
  process.env.EMAIL_REQUIRE_PDF_ATTACHMENT = "true";

  const prisma = {
    consultation: {
      findFirst: async () => ({
        id: "consultation-go-invalid",
        tenantId: "tenant-1",
        workspaceId: "workspace-1",
        providerId: "provider-go",
        requestedAt: new Date("2026-06-17T12:00:00.000Z"),
        municipalRegistration: "5211476",
        provider: { code: "goiania", name: "Goiania" },
        normalizedDebts: [
          {
            debtType: "ISS",
            debtYear: 2026,
            debtReference: "REF-GO-1",
            totalAmount: 700,
            dueDate: new Date("2026-06-17T00:00:00.000Z"),
            externalId: null,
            metadata: {}
          }
        ],
        evidences: [],
        pdfInterceptions: [],
        rawPayloads: []
      })
    },
    client: {
      findFirst: async () => ({
        id: "client-1",
        name: "Cliente Teste",
        document: "54067594000187",
        status: "ACTIVE",
        processingBlocked: false,
        isTest: false
      })
    },
    clientProviderAccount: {
      findFirst: async () => ({ id: "provider-account-1" })
    },
    emailDispatch: {
      create: async () => {
        throw new Error("nao deveria criar dispatch");
      }
    },
    emailAttachment: { create: async () => null },
    emailEvent: { createMany: async () => ({ count: 0 }) }
  };

  const service = new EmailDispatchService(
    prisma,
    { ensureClient: async () => ({ id: "client-1" }) },
    { resolve: async () => ({ toEmails: ["cliente@real.com"], ccEmails: [], bccEmails: [], metadata: {}, primaryContactId: "contact-1" }) },
    new EmailTemplateService({}),
    {
      resolve: async () => ({
        attachments: [],
        validations: [
          {
            providerCode: "goiania",
            source: "consultation-evidence",
            path: "storage/evidences/goiania/fake.pdf",
            filename: "fake.pdf",
            valid: false,
            reason: "NON_FINAL_GUIDE_PDF",
            metadata: {
              source: "html-to-pdf",
              finalUrl: "https://tributos.goiania.go.gov.br/PortalTributos/ListaDebitos"
            }
          }
        ]
      })
    },
    { buildDeliveryPlan: () => ({ blockingReason: null, deliveryMode: "unavailable", deliveryValidated: false, secureLinks: [], secureLinkDeliveryAvailable: false, secureLinkExternallyReachable: false }) },
    { createMany: async () => [] },
    {
      shouldSendOnlyWhenDebts: () => true,
      requirePdfAttachment: () => true,
      isTestModeEnabled: () => true,
      getTestRecipient: () => "teste@example.com",
      isProviderDeliveryRequired: () => true
    }
  );

  await assert.rejects(
    () => service.createDryRun({
      clientId: "client-1",
      consultationId: "consultation-go-invalid",
      templateKey: "municipal_debts_found",
      includeAttachments: true
    }, {
      tenantId: "tenant-1",
      workspaceId: "workspace-1",
      correlationId: "corr-go-invalid"
    }),
    /BLOCKED_NON_FINAL_GUIDE_PDF/
  );

  process.env.EMAIL_REQUIRE_PDF_ATTACHMENT = previous;
});

test("EmailDispatchService registra attachmentsCount no metadata do dispatch", async () => {
  const prisma = {
    consultation: {
      findFirst: async () => ({
        id: "consultation-1",
        tenantId: "tenant-1",
        workspaceId: "workspace-1",
        providerId: "provider-1",
        requestedAt: new Date("2026-06-11T12:00:00.000Z"),
        municipalRegistration: "45282371",
        provider: { code: "aparecida", name: "Aparecida de Goiania" },
        normalizedDebts: [
          {
            debtType: "ISS",
            debtYear: 2026,
            debtReference: "REF-1",
            totalAmount: 500,
            dueDate: new Date("2026-06-11T00:00:00.000Z"),
            externalId: null,
            metadata: {}
          }
        ],
        evidences: [],
        pdfInterceptions: [],
        rawPayloads: []
      })
    },
    client: {
      findFirst: async () => ({
        id: "client-1",
        name: "Cliente Teste",
        document: "54067594000187",
        status: "ACTIVE",
        processingBlocked: false,
        isTest: false
      })
    },
    clientProviderAccount: {
      findFirst: async () => ({ id: "provider-account-1" })
    },
    emailDispatch: {
      create: async ({ data }) => ({
        id: "dispatch-1",
        ...data,
        consultationId: data.consultationId,
        providerId: data.providerId,
        clientProviderAccountId: data.clientProviderAccountId,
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
        createdAt: new Date("2026-06-11T12:00:00.000Z"),
        updatedAt: new Date("2026-06-11T12:00:00.000Z")
      }),
      update: async ({ data }) => ({
        id: "dispatch-1",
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
        bodyHtml: data.bodyHtml ?? "<p>Body</p>",
        fromEmail: "dry-run@fiscal.local",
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
        requestedAt: new Date("2026-06-11T12:00:00.000Z"),
        dispatchedAt: null,
        acceptedAt: null,
        failedAt: null,
        lastStatusCheckAt: null,
        lastErrorCode: null,
        lastErrorMessage: null,
        metadata: data.metadata ?? null,
        createdAt: new Date("2026-06-11T12:00:00.000Z"),
        updatedAt: new Date("2026-06-11T12:00:00.000Z")
      })
    },
    emailAttachment: {
      create: async ({ data }) => ({
        id: "attachment-1",
        ...data,
        providerAttachmentRef: null,
        createdAt: new Date("2026-06-11T12:00:00.000Z")
      })
    }
  };

  const service = new EmailDispatchService(
    prisma,
    { ensureClient: async () => ({ id: "client-1" }) },
    { resolve: async () => ({ toEmails: ["cliente@real.com"], ccEmails: [], bccEmails: [], metadata: {}, primaryContactId: "contact-1" }) },
    {
      renderOperationTemplateFromPayload: async () => ({
        templateKey: "municipal_debts_found",
        subject: "Assunto",
        bodyText: "Body",
        bodyHtml: "<p>Body</p>",
        metadata: {}
      })
    },
    {
      resolve: async () => ({
        attachments: [{
          fileName: "duam.pdf",
          filePath: "storage/guides/aparecida/duam.pdf",
          mimeType: "application/pdf",
          sourceType: "STORAGE_PATH",
          attachIntent: "ATTACHMENT",
          attachStatus: "READY",
          sizeBytes: 123,
          checksum: "sha",
          metadata: { source: "existing-guide" }
        }],
        validations: [{ valid: true, reason: "VALID_PDF", path: "storage/guides/aparecida/duam.pdf", filename: "duam.pdf", providerCode: "aparecida", source: "existing-guide" }]
      })
    },
    {
      buildDeliveryPlan: () => ({
        blockingReason: null,
        deliveryMode: "attachment",
        deliveryValidated: true,
        secureLinks: [],
        secureLinkDeliveryAvailable: false,
        secureLinkExternallyReachable: false
      })
    },
    {
      createMany: async (_id, _source, events) => events.map((event, index) => ({
        id: `event-${index}`,
        emailDispatchId: "dispatch-1",
        providerMessageId: null,
        eventType: event.eventType,
        eventAt: new Date("2026-06-11T12:00:00.000Z"),
        source: "test",
        payload: event.payload ?? null,
        createdAt: new Date("2026-06-11T12:00:00.000Z")
      }))
    },
    {
      shouldSendOnlyWhenDebts: () => true,
      requirePdfAttachment: () => false,
      isTestModeEnabled: () => true,
      getTestRecipient: () => "teste@example.com",
      isProviderDeliveryRequired: () => true
    }
  );

  const result = await service.createDryRun({
    clientId: "client-1",
    consultationId: "consultation-1",
    templateKey: "municipal_debts_found",
    includeAttachments: true
  }, {
    tenantId: "tenant-1",
    workspaceId: "workspace-1",
    correlationId: "corr-1"
  });

  assert.equal(result.dispatch.metadata.attachmentsCount, 1);
  assert.equal(result.dispatch.metadata.attachmentDeliveryValidated, true);
  assert.equal(result.attachments.length, 1);
});

test("EmailDispatchService bloqueia envio quando nao ha anexo utilizavel nem link seguro externo", async () => {
  const previous = {
    attachmentSupport: process.env.LOCAWEB_SMTP_ATTACHMENT_SUPPORT,
    baseUrl: process.env.EMAIL_ATTACHMENT_PUBLIC_BASE_URL,
    apiBaseUrl: process.env.API_BASE_URL
  };
  process.env.LOCAWEB_SMTP_ATTACHMENT_SUPPORT = "false";
  process.env.EMAIL_ATTACHMENT_PUBLIC_BASE_URL = "";
  process.env.API_BASE_URL = "";

  const service = new EmailDispatchService(
    {
      consultation: {
        findFirst: async () => ({
          id: "consultation-1",
          tenantId: "tenant-1",
          workspaceId: "workspace-1",
          providerId: "provider-1",
          requestedAt: new Date("2026-06-11T12:00:00.000Z"),
          municipalRegistration: "7076622",
          provider: { code: "goiania", name: "Goiania" },
          normalizedDebts: [
            {
              debtType: "ISS",
              debtYear: 2026,
              debtReference: "REF-1",
              totalAmount: 305.42,
              dueDate: new Date("2026-06-11T00:00:00.000Z"),
              externalId: null,
              metadata: {}
            }
          ],
          evidences: [],
          pdfInterceptions: [],
          rawPayloads: []
        })
      },
      client: {
        findFirst: async () => ({
          id: "client-1",
          name: "Cliente Teste",
          document: "54067594000187",
          status: "ACTIVE",
          processingBlocked: false,
          isTest: false
        })
      },
      clientProviderAccount: { findFirst: async () => ({ id: "provider-account-1" }) },
      emailDispatch: {
        create: async ({ data }) => ({
          id: "dispatch-1",
          ...data,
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
          createdAt: new Date("2026-06-11T12:00:00.000Z"),
          updatedAt: new Date("2026-06-11T12:00:00.000Z")
        }),
        delete: async () => ({ id: "dispatch-1" }),
        update: async () => {
          throw new Error("nao deveria atualizar dispatch final");
        }
      },
      emailAttachment: {
        create: async ({ data }) => ({
          id: "attachment-1",
          ...data,
          providerAttachmentRef: null,
          createdAt: new Date("2026-06-11T12:00:00.000Z")
        })
      }
    },
    { ensureClient: async () => ({ id: "client-1" }) },
    { resolve: async () => ({ toEmails: ["cliente@real.com"], ccEmails: [], bccEmails: [], metadata: {}, primaryContactId: "contact-1" }) },
    new EmailTemplateService({}),
    {
      resolve: async () => ({
        attachments: [
          {
            fileName: "duam.pdf",
            filePath: "storage/evidences/goiania/duam.pdf",
            mimeType: "application/pdf",
            sourceType: "CONSULTATION_EVIDENCE",
            attachIntent: "ATTACHMENT",
            attachStatus: "READY",
            sizeBytes: 123,
            checksum: "sha",
            metadata: { source: "existing-guide" }
          }
        ],
        validations: []
      })
    },
    new EmailAttachmentDeliveryService(
      { emailAttachment: { findFirst: async () => null } },
      { sign: () => "token", verify: () => ({}) }
    ),
    { createMany: async () => [] },
    {
      shouldSendOnlyWhenDebts: () => true,
      requirePdfAttachment: () => true,
      isTestModeEnabled: () => true,
      getTestRecipient: () => "teste@example.com",
      isProviderDeliveryRequired: () => true
    }
  );

  await assert.rejects(
    () => service.createDryRun({
      clientId: "client-1",
      consultationId: "consultation-1",
      templateKey: "municipal_debts_found",
      includeAttachments: true
    }, {
      tenantId: "tenant-1",
      workspaceId: "workspace-1",
      correlationId: "corr-1"
    }),
    /BLOCKED_ATTACHMENT_DELIVERY_UNAVAILABLE/
  );

  process.env.LOCAWEB_SMTP_ATTACHMENT_SUPPORT = previous.attachmentSupport;
  process.env.EMAIL_ATTACHMENT_PUBLIC_BASE_URL = previous.baseUrl;
  process.env.API_BASE_URL = previous.apiBaseUrl;
});

test("EmailDispatchSenderService em modo teste redireciona destinatario efetivo", async () => {
  const previous = {
    mode: process.env.EMAIL_DELIVERY_MODE,
    testMode: process.env.EMAIL_TEST_MODE,
    testRecipient: process.env.EMAIL_TEST_RECIPIENT
  };
  process.env.EMAIL_DELIVERY_MODE = "dry-run";
  process.env.EMAIL_TEST_MODE = "true";
  process.env.EMAIL_TEST_RECIPIENT = "qa@example.com";

  const prisma = {
    emailDispatch: {
      findFirst: async () => ({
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
        bodyHtml: "<p>Body</p>",
        fromEmail: "origem@teste.com",
        toEmails: ["real@cliente.com"],
        ccEmails: [],
        bccEmails: [],
        headers: {},
        status: "READY",
        providerName: "locaweb",
        providerMessageId: null,
        providerLocation: null,
        providerHttpStatus: null,
        scheduledFor: null,
        requestedAt: new Date("2026-06-11T12:00:00.000Z"),
        dispatchedAt: null,
        acceptedAt: null,
        failedAt: null,
        lastStatusCheckAt: null,
        lastErrorCode: null,
        lastErrorMessage: null,
        metadata: null,
        createdAt: new Date("2026-06-11T12:00:00.000Z"),
        updatedAt: new Date("2026-06-11T12:00:00.000Z"),
        attachments: []
      }),
      update: async ({ data }) => ({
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
        bodyHtml: "<p>Body</p>",
        fromEmail: "origem@teste.com",
        toEmails: ["real@cliente.com"],
        ccEmails: [],
        bccEmails: [],
        headers: {},
        status: data.status,
        providerName: "locaweb",
        providerMessageId: null,
        providerLocation: null,
        providerHttpStatus: null,
        scheduledFor: null,
        requestedAt: new Date("2026-06-11T12:00:00.000Z"),
        dispatchedAt: null,
        acceptedAt: null,
        failedAt: null,
        lastStatusCheckAt: null,
        lastErrorCode: null,
        lastErrorMessage: null,
        metadata: data.metadata ?? null,
        createdAt: new Date("2026-06-11T12:00:00.000Z"),
        updatedAt: new Date("2026-06-11T12:00:00.000Z")
      })
    },
    emailAttachment: { updateMany: async () => ({ count: 0 }) }
  };

  const sender = new EmailDispatchSenderService(
    prisma,
    {
      createMany: async (_id, _source, events) => events.map((event, index) => ({
        id: `event-${index}`,
        emailDispatchId: "dispatch-1",
        providerMessageId: null,
        eventType: event.eventType,
        eventAt: new Date("2026-06-11T12:00:00.000Z"),
        source: "test",
        payload: event.payload ?? null,
        createdAt: new Date("2026-06-11T12:00:00.000Z")
      }))
    },
    { sendMessage: async () => { throw new Error("nao deveria enviar"); } },
    {
      buildDeliveryPlan: () => ({ blockingReason: null, deliveryMode: "attachment", deliveryValidated: true }),
      providerSupportsAttachments: () => true
    }
  );

  const result = await sender.send({
    dispatchId: "dispatch-1",
    tenantId: "tenant-1",
    workspaceId: "workspace-1"
  });

  assert.deepEqual(result.effectiveRecipients, ["qa@example.com"]);
  assert.equal(result.dispatch.status, "DRY_RUN");

  process.env.EMAIL_DELIVERY_MODE = previous.mode;
  process.env.EMAIL_TEST_MODE = previous.testMode;
  process.env.EMAIL_TEST_RECIPIENT = previous.testRecipient;
});

test("buildLocawebBody gera multipart/mixed com attachment PDF real", async () => {
  const pdfPath = path.resolve(process.cwd(), "tests", "fixtures", "email", "valid-tax-guide.pdf");
  const result = await buildLocawebBody({
    bodyText: "Resumo em texto",
    bodyHtml: "<p>Resumo em html</p>",
    attachments: [
      {
        fileName: "taxa-municipal-aparecida.pdf",
        filePath: pdfPath,
        mimeType: "application/pdf"
      }
    ]
  });

  assert.match(result.headers["Content-Type"], /multipart\/mixed/);
  assert.match(result.body, /Content-Type: text\/html; charset=utf-8/);
  assert.doesNotMatch(result.body, /multipart\/alternative/);
  assert.match(result.body, /Content-Disposition: attachment; filename=\"taxa-municipal-aparecida\.pdf\"/);
  assert.match(result.body, /JVBERi0x/);
  assert.doesNotMatch(result.body, /tests[\\/]+fixtures/i);
});

test("EmailDispatchSenderService envia attachment real no payload do provider", async () => {
  const previous = {
    mode: process.env.EMAIL_DELIVERY_MODE,
    realEnabled: process.env.EMAIL_REAL_SEND_ENABLED,
    testMode: process.env.EMAIL_TEST_MODE,
    testRecipient: process.env.EMAIL_TEST_RECIPIENT,
    attachmentSupport: process.env.LOCAWEB_SMTP_ATTACHMENT_SUPPORT,
    token: process.env.LOCAWEB_SMTP_TOKEN
  };
  process.env.EMAIL_DELIVERY_MODE = "real";
  process.env.EMAIL_REAL_SEND_ENABLED = "true";
  process.env.EMAIL_TEST_MODE = "true";
  process.env.EMAIL_TEST_RECIPIENT = "qa@example.com";
  process.env.LOCAWEB_SMTP_ATTACHMENT_SUPPORT = "true";
  process.env.LOCAWEB_SMTP_TOKEN = "token-fake";

  const pdfPath = path.resolve(process.cwd(), "tests", "fixtures", "email", "valid-tax-guide.pdf");
  let capturedInput = null;
  const prisma = {
    emailDispatch: {
      findFirst: async () => ({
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
        bodyHtml: "<p>Body</p>",
        fromEmail: "origem@teste.com",
        toEmails: ["real@cliente.com"],
        ccEmails: [],
        bccEmails: [],
        headers: {},
        status: "READY",
        providerName: "locaweb",
        providerMessageId: null,
        providerLocation: null,
        providerHttpStatus: null,
        scheduledFor: null,
        requestedAt: new Date("2026-06-11T12:00:00.000Z"),
        dispatchedAt: null,
        acceptedAt: null,
        failedAt: null,
        lastStatusCheckAt: null,
        lastErrorCode: null,
        lastErrorMessage: null,
        metadata: null,
        createdAt: new Date("2026-06-11T12:00:00.000Z"),
        updatedAt: new Date("2026-06-11T12:00:00.000Z"),
        attachments: [
          {
            id: "attachment-1",
            fileName: "taxa-municipal-aparecida.pdf",
            filePath: pdfPath,
            mimeType: "application/pdf",
            attachStatus: "READY"
          }
        ]
      }),
      update: async ({ data }) => ({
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
        bodyHtml: "<p>Body</p>",
        fromEmail: "origem@teste.com",
        toEmails: ["real@cliente.com"],
        ccEmails: [],
        bccEmails: [],
        headers: {},
        status: data.status,
        providerName: "locaweb",
        providerMessageId: data.providerMessageId ?? "8",
        providerLocation: data.providerLocation ?? "http://api.smtplw.com.br/v1/messages/8",
        providerHttpStatus: data.providerHttpStatus ?? 201,
        scheduledFor: null,
        requestedAt: new Date("2026-06-11T12:00:00.000Z"),
        dispatchedAt: data.dispatchedAt ?? new Date("2026-06-11T12:00:00.000Z"),
        acceptedAt: data.acceptedAt ?? new Date("2026-06-11T12:00:00.000Z"),
        failedAt: null,
        lastStatusCheckAt: null,
        lastErrorCode: null,
        lastErrorMessage: null,
        metadata: data.metadata ?? null,
        createdAt: new Date("2026-06-11T12:00:00.000Z"),
        updatedAt: new Date("2026-06-11T12:00:00.000Z")
      })
    },
    emailAttachment: {
      updateMany: async () => ({ count: 1 })
    }
  };

  const sender = new EmailDispatchSenderService(
    prisma,
    {
      createMany: async (_id, _source, events) => events.map((event, index) => ({
        id: `event-${index}`,
        emailDispatchId: "dispatch-1",
        providerMessageId: event.providerMessageId ?? null,
        eventType: event.eventType,
        eventAt: new Date("2026-06-11T12:00:00.000Z"),
        source: "test",
        payload: event.payload ?? null,
        createdAt: new Date("2026-06-11T12:00:00.000Z")
      }))
    },
    {
      sendMessage: async (input) => {
        capturedInput = input;
        return {
          accepted: true,
          httpStatus: 201,
          locationHeader: "http://api.smtplw.com.br/v1/messages/8",
          providerMessageId: "8",
          rawResponse: {}
        };
      }
    },
    {
      buildDeliveryPlan: () => ({ blockingReason: null, deliveryMode: "attachment", deliveryValidated: true }),
      providerSupportsAttachments: () => true
    }
  );

  const result = await sender.send({
    dispatchId: "dispatch-1",
    tenantId: "tenant-1",
    workspaceId: "workspace-1"
  });

  assert.equal(result.dispatch.providerMessageId, "8");
  assert.equal(result.dispatch.status, "ACCEPTED");
  assert.equal(result.dispatch.metadata.providerAccepted, true);
  assert.equal(result.dispatch.metadata.deliveryConfirmed, false);
  assert.equal(result.dispatch.metadata.inboxConfirmed, false);
  assert.equal(result.dispatch.metadata.attachmentPayloadValidated, true);
  assert.equal(result.dispatch.metadata.attachmentInboxConfirmed, false);
  assert.equal(result.dispatch.metadata.providerDeliveryRequired, true);
  assert.equal(result.dispatch.metadata.operationalDeliveryReady, false);
  assert.equal(result.dispatch.metadata.deliveryReadinessReason, "PROVIDER_ACCEPTED_NOT_SENT");
  assert.match(capturedInput.headers["Content-Type"], /multipart\/mixed/);
  assert.match(capturedInput.body, /Content-Disposition: attachment;/);

  process.env.EMAIL_DELIVERY_MODE = previous.mode;
  process.env.EMAIL_REAL_SEND_ENABLED = previous.realEnabled;
  process.env.EMAIL_TEST_MODE = previous.testMode;
  process.env.EMAIL_TEST_RECIPIENT = previous.testRecipient;
  process.env.LOCAWEB_SMTP_ATTACHMENT_SUPPORT = previous.attachmentSupport;
  process.env.LOCAWEB_SMTP_TOKEN = previous.token;
});

test("EmailDispatchSenderService remove legado contraditorio apos reteste valido com anexo", async () => {
  const previous = {
    mode: process.env.EMAIL_DELIVERY_MODE,
    realEnabled: process.env.EMAIL_REAL_SEND_ENABLED,
    testMode: process.env.EMAIL_TEST_MODE,
    testRecipient: process.env.EMAIL_TEST_RECIPIENT,
    attachmentSupport: process.env.LOCAWEB_SMTP_ATTACHMENT_SUPPORT,
    token: process.env.LOCAWEB_SMTP_TOKEN
  };
  process.env.EMAIL_DELIVERY_MODE = "real";
  process.env.EMAIL_REAL_SEND_ENABLED = "true";
  process.env.EMAIL_TEST_MODE = "true";
  process.env.EMAIL_TEST_RECIPIENT = "qa@example.com";
  process.env.LOCAWEB_SMTP_ATTACHMENT_SUPPORT = "true";
  process.env.LOCAWEB_SMTP_TOKEN = "token-fake";

  const pdfPath = path.resolve(process.cwd(), "tests", "fixtures", "email", "valid-tax-guide.pdf");

  const prisma = {
    emailDispatch: {
      findFirst: async () => ({
        id: "dispatch-legacy",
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
        bodyHtml: "<p>Body</p>",
        fromEmail: "origem@teste.com",
        toEmails: ["real@cliente.com"],
        ccEmails: [],
        bccEmails: [],
        headers: {},
        status: "READY",
        providerName: "locaweb",
        providerMessageId: null,
        providerLocation: null,
        providerHttpStatus: null,
        scheduledFor: null,
        requestedAt: new Date("2026-06-11T12:00:00.000Z"),
        dispatchedAt: null,
        acceptedAt: null,
        failedAt: null,
        lastStatusCheckAt: null,
        lastErrorCode: null,
        lastErrorMessage: null,
        metadata: {
          attachmentDeliveryLegacyReason: "email_sent_without_attachment_before_fix",
          attachmentDeliveryValidated: false,
          providerAttachmentMode: "body-only"
        },
        createdAt: new Date("2026-06-11T12:00:00.000Z"),
        updatedAt: new Date("2026-06-11T12:00:00.000Z"),
        attachments: [
          {
            id: "attachment-1",
            fileName: "taxa-municipal-aparecida.pdf",
            filePath: pdfPath,
            mimeType: "application/pdf",
            attachStatus: "READY"
          }
        ]
      }),
      update: async ({ data }) => ({
        id: "dispatch-legacy",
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
        bodyHtml: "<p>Body</p>",
        fromEmail: "origem@teste.com",
        toEmails: ["real@cliente.com"],
        ccEmails: [],
        bccEmails: [],
        headers: {},
        status: data.status,
        providerName: "locaweb",
        providerMessageId: data.providerMessageId ?? "72",
        providerLocation: data.providerLocation ?? "http://api.smtplw.com.br/v1/messages/72",
        providerHttpStatus: data.providerHttpStatus ?? 201,
        scheduledFor: null,
        requestedAt: new Date("2026-06-11T12:00:00.000Z"),
        dispatchedAt: data.dispatchedAt ?? new Date("2026-06-11T12:00:00.000Z"),
        acceptedAt: data.acceptedAt ?? new Date("2026-06-11T12:00:00.000Z"),
        failedAt: null,
        lastStatusCheckAt: null,
        lastErrorCode: null,
        lastErrorMessage: null,
        metadata: data.metadata ?? null,
        createdAt: new Date("2026-06-11T12:00:00.000Z"),
        updatedAt: new Date("2026-06-11T12:00:00.000Z")
      })
    },
    emailAttachment: {
      updateMany: async () => ({ count: 1 })
    }
  };

  const sender = new EmailDispatchSenderService(
    prisma,
    {
      createMany: async (_id, _source, events) => events.map((event, index) => ({
        id: `event-${index}`,
        emailDispatchId: "dispatch-legacy",
        providerMessageId: event.providerMessageId ?? null,
        eventType: event.eventType,
        eventAt: new Date("2026-06-11T12:00:00.000Z"),
        source: "test",
        payload: event.payload ?? null,
        createdAt: new Date("2026-06-11T12:00:00.000Z")
      }))
    },
    {
      sendMessage: async () => ({
        accepted: true,
        httpStatus: 201,
        locationHeader: "http://api.smtplw.com.br/v1/messages/72",
        providerMessageId: "72",
        rawResponse: {}
      })
    },
    {
      buildDeliveryPlan: () => ({ blockingReason: null, deliveryMode: "attachment", deliveryValidated: true }),
      providerSupportsAttachments: () => true
    }
  );

  const result = await sender.send({
    dispatchId: "dispatch-legacy",
    tenantId: "tenant-1",
    workspaceId: "workspace-1"
  });

  assert.equal(result.dispatch.metadata.attachmentDeliveryLegacyReason, undefined);
  assert.equal(result.dispatch.metadata.attachmentDeliveryRetestResult, "attachment_sent");
  assert.equal(typeof result.dispatch.metadata.attachmentDeliveryRetestedAt, "string");
  assert.equal(result.dispatch.metadata.attachmentDeliveryLegacyHistory.previousReason, "email_sent_without_attachment_before_fix");

  process.env.EMAIL_DELIVERY_MODE = previous.mode;
  process.env.EMAIL_REAL_SEND_ENABLED = previous.realEnabled;
  process.env.EMAIL_TEST_MODE = previous.testMode;
  process.env.EMAIL_TEST_RECIPIENT = previous.testRecipient;
  process.env.LOCAWEB_SMTP_ATTACHMENT_SUPPORT = previous.attachmentSupport;
  process.env.LOCAWEB_SMTP_TOKEN = previous.token;
});
