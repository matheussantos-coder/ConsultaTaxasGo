const fs = require("node:fs/promises");
const path = require("node:path");
const { PrismaClient } = require("@prisma/client");

const { ClientsService } = require("../apps/fiscal-gateway-api/dist/modules/clients/clients.service.js");
const { EmailRecipientResolver } = require("../apps/fiscal-gateway-api/dist/modules/email/email-recipient-resolver.service.js");
const { EmailTemplateService } = require("../apps/fiscal-gateway-api/dist/modules/email/email-template.service.js");
const { EmailDispatchService } = require("../apps/fiscal-gateway-api/dist/modules/email/email-dispatch.service.js");
const { EmailEventService } = require("../apps/fiscal-gateway-api/dist/modules/email/email-event.service.js");
const { EmailDispatchSenderService } = require("../apps/fiscal-gateway-api/dist/modules/email/email-dispatch-sender.service.js");
const { EmailAutoDispatchConfigService } = require("../apps/fiscal-gateway-api/dist/modules/email/email-auto-dispatch-config.service.js");
const { TaxGuideAttachmentResolver } = require("../apps/fiscal-gateway-api/dist/modules/email/tax-guide-attachment-resolver.service.js");
const { LocawebSmtpClient } = require("../apps/fiscal-gateway-api/dist/modules/email/locaweb-smtp.client.js");

async function main() {
  if ((process.env.EMAIL_TAX_SMOKE_ENABLED ?? "false").trim().toLowerCase() !== "true") {
    throw new Error("EMAIL_TAX_SMOKE_ENABLED=false");
  }

  process.env.EMAIL_TEST_MODE = "true";
  process.env.EMAIL_DELIVERY_MODE = process.env.EMAIL_DELIVERY_MODE || "dry-run";

  if (!process.env.EMAIL_TEST_RECIPIENT?.trim()) {
    throw new Error("EMAIL_TEST_RECIPIENT ausente");
  }

  const providerCode = (process.env.EMAIL_TAX_SMOKE_PROVIDER ?? "aparecida").trim().toLowerCase();
  const prisma = new PrismaClient();

  try {
    let consultation;
    try {
      consultation = await resolveConsultation(prisma, providerCode, process.env.EMAIL_TAX_SMOKE_CONSULTATION_ID?.trim());
    } catch (error) {
      const artifactDir = await createArtifactDir();
      const fallback = await runFixtureFallback(providerCode, artifactDir);
      console.log(JSON.stringify(fallback, null, 2));
      return;
    }
    if (!consultation) {
      throw new Error(`Nenhuma consulta elegivel encontrada para ${providerCode}`);
    }

    const client = await prisma.client.findFirst({
      where: {
        tenantId: consultation.tenantId,
        workspaceId: consultation.workspaceId,
        providerAccounts: {
          some: {
            providerId: consultation.providerId,
            municipalRegistration: consultation.municipalRegistration
          }
        }
      },
      include: {
        contacts: {
          where: { isActive: true },
          orderBy: [{ isPrimary: "desc" }, { isBilling: "desc" }, { createdAt: "asc" }]
        }
      }
    });

    if (!client) {
      throw new Error("Cliente elegivel nao encontrado para a consulta");
    }

    const artifactDir = await createArtifactDir();
    const config = new EmailAutoDispatchConfigService();
    const recipientResolver = new EmailRecipientResolver(prisma);
    const templateService = new EmailTemplateService(prisma);
    const attachmentResolver = new TaxGuideAttachmentResolver(prisma);
    const eventService = new EmailEventService(prisma);
    const dispatchService = new EmailDispatchService(
      prisma,
      new ClientsService(prisma),
      recipientResolver,
      templateService,
      attachmentResolver,
      eventService,
      config
    );
    const senderService = new EmailDispatchSenderService(
      prisma,
      eventService,
      new LocawebSmtpClient()
    );

    const created = await dispatchService.createDryRun({
      clientId: client.id,
      consultationId: consultation.id,
      templateKey: "municipal_debts_found",
      includeAttachments: (process.env.EMAIL_ATTACH_GUIDES ?? "true").trim().toLowerCase() === "true"
    }, {
      tenantId: consultation.tenantId,
      workspaceId: consultation.workspaceId,
      correlationId: `smoke-email-tax-${Date.now()}`
    });

    const sent = await senderService.send({
      dispatchId: created.dispatch.id,
      tenantId: consultation.tenantId,
      workspaceId: consultation.workspaceId
    });

    const payload = buildEmailPayloadSnapshot(consultation, client, created.attachments);
    const validation = created.dispatch.metadata?.attachmentsValidation ?? [];

    await writeJson(path.join(artifactDir, "metadata.json"), {
      generatedAt: new Date().toISOString(),
      providerCode,
      consultationId: consultation.id,
      tenantId: consultation.tenantId,
      workspaceId: consultation.workspaceId,
      emailTestMode: process.env.EMAIL_TEST_MODE,
      emailTestRecipient: process.env.EMAIL_TEST_RECIPIENT,
      attachGuides: process.env.EMAIL_ATTACH_GUIDES,
      requirePdfAttachment: process.env.EMAIL_REQUIRE_PDF_ATTACHMENT
    });
    await writeJson(path.join(artifactDir, "email-payload.json"), payload);
    await writeJson(path.join(artifactDir, "attachments-validation.json"), validation);
    await writeJson(path.join(artifactDir, "dispatch-result.json"), sent);
    await fs.writeFile(path.join(artifactDir, "rendered-email.html"), created.dispatch.bodyHtml ?? "", "utf8");
    await fs.writeFile(path.join(artifactDir, "rendered-email.txt"), created.dispatch.bodyText ?? "", "utf8");

    console.log(JSON.stringify({
      artifactDir,
      consultationId: consultation.id,
      providerCode,
      dispatchId: sent.dispatch.id,
      status: sent.dispatch.status,
      providerMessageId: sent.dispatch.providerMessageId,
      effectiveRecipients: sent.effectiveRecipients,
      attachmentsCount: created.attachments.length
    }, null, 2));
  } finally {
    await prisma.$disconnect();
  }
}

async function runFixtureFallback(providerCode, artifactDir) {
  if (providerCode !== "aparecida") {
    throw new Error(`fixture fallback indisponivel para ${providerCode}`);
  }

  const root = path.resolve(process.cwd(), "storage", "guides", "aparecida");
  const latest = await findLatestFile(root, "guide-result.json");
  if (!latest) {
    throw new Error("Nenhum guide-result.json encontrado para fallback de Aparecida");
  }

  const baseDir = path.dirname(latest);
  const guideResult = JSON.parse(await fs.readFile(path.join(baseDir, "guide-result.json"), "utf8"));
  const metadata = JSON.parse(await fs.readFile(path.join(baseDir, "metadata.json"), "utf8"));
  const pdfPath = path.join(baseDir, "duam.pdf");
  const pdfHeader = await fs.readFile(pdfPath).catch(() => Buffer.alloc(0));
  const validPdf = String(pdfHeader.subarray(0, 4)) === "%PDF";
  const payload = {
    providerCode: "aparecida",
    municipalityName: "Aparecida de Goiania",
    taxpayerName: metadata?.selectedTaxpayer?.nome ?? "Contribuinte",
    documentMasked: metadata?.documentMasked ?? null,
    consultationId: process.env.EMAIL_TAX_SMOKE_CONSULTATION_ID || "fixture-fallback",
    generatedAt: new Date().toISOString(),
    debts: [
      {
        providerCode: "aparecida",
        municipalityName: "Aparecida de Goiania",
        taxpayerName: metadata?.selectedTaxpayer?.nome ?? "Contribuinte",
        documentMasked: metadata?.documentMasked ?? null,
        registration: metadata?.selectedTaxpayer?.inscricao ?? null,
        debtType: metadata?.selectedDebt?.type ?? metadata?.selectedDebt?.description ?? "Taxa municipal",
        year: metadata?.selectedDebt?.year ?? null,
        reference: String(guideResult?.duam ?? metadata?.selectedDebt?.municipalKey ?? "-"),
        installment: guideResult?.parcela ?? null,
        dueDate: metadata?.selectedDebt?.dueDate ?? null,
        amount: Number(metadata?.selectedDebt?.amount ?? 0),
        municipalIdentifier: String(guideResult?.duam ?? metadata?.selectedDebt?.municipalKey ?? "-")
      }
    ],
    totalAmount: Number(metadata?.selectedDebt?.amount ?? 0),
    attachments: validPdf
      ? [{
          filename: "aparecida-duam.pdf",
          path: pdfPath,
          contentType: "application/pdf",
          providerCode: "aparecida",
          source: "existing-guide"
        }]
      : []
  };

  const templateService = new EmailTemplateService({});
  const rendered = templateService.renderMunicipalDebtsFoundFromPayload({
    templateKey: "municipal_debts_found",
    payload,
    testModeEnabled: true
  });

  const validations = [{
    providerCode: "aparecida",
    source: "existing-guide",
    path: pdfPath,
    filename: "duam.pdf",
    valid: validPdf,
    reason: validPdf ? "VALID_PDF" : "INVALID_PDF_HEADER"
  }];

  await writeJson(path.join(artifactDir, "metadata.json"), {
    generatedAt: new Date().toISOString(),
    providerCode,
    mode: "fixture-fallback",
    effectiveRecipient: process.env.EMAIL_TEST_RECIPIENT
  });
  await writeJson(path.join(artifactDir, "email-payload.json"), payload);
  await writeJson(path.join(artifactDir, "attachments-validation.json"), validations);
  await writeJson(path.join(artifactDir, "dispatch-result.json"), {
    mode: "fixture-fallback",
    status: "DRY_RUN",
    providerMessageId: null,
    effectiveRecipients: [process.env.EMAIL_TEST_RECIPIENT],
    attachmentsCount: payload.attachments.length
  });
  await fs.writeFile(path.join(artifactDir, "rendered-email.html"), rendered.bodyHtml ?? "", "utf8");
  await fs.writeFile(path.join(artifactDir, "rendered-email.txt"), rendered.bodyText ?? "", "utf8");

  return {
    artifactDir,
    providerCode,
    mode: "fixture-fallback",
    attachmentsCount: payload.attachments.length,
    effectiveRecipients: [process.env.EMAIL_TEST_RECIPIENT]
  };
}

async function resolveConsultation(prisma, providerCode, consultationId) {
  const where = {
    ...(consultationId ? { id: consultationId } : {}),
    provider: { code: providerCode },
    status: "SUCCESS",
    normalizedDebts: { some: {} }
  };

  return prisma.consultation.findFirst({
    where,
    include: {
      provider: true,
      normalizedDebts: {
        orderBy: { dueDate: "asc" }
      }
    },
    orderBy: {
      requestedAt: "desc"
    }
  });
}

function buildEmailPayloadSnapshot(consultation, client, attachments) {
  const documentMasked = maskDocument(client.document);
  const debts = consultation.normalizedDebts.map((debt) => {
    const metadata = debt.metadata ?? {};
    return {
      providerCode: consultation.provider.code,
      municipalityName: consultation.provider.name,
      taxpayerName: client.name,
      documentMasked,
      registration: consultation.municipalRegistration,
      debtType: debt.debtType,
      year: debt.debtYear,
      reference: debt.debtReference,
      installment: metadata.installment ?? null,
      dueDate: debt.dueDate ? formatDate(debt.dueDate) : null,
      amount: Number(debt.totalAmount),
      municipalIdentifier: metadata.municipalKey ?? debt.externalId ?? debt.debtReference
    };
  });

  return {
    providerCode: consultation.provider.code,
    municipalityName: consultation.provider.name,
    taxpayerName: client.name,
    documentMasked,
    consultationId: consultation.id,
    generatedAt: consultation.requestedAt.toISOString(),
    debts,
    totalAmount: debts.reduce((sum, debt) => sum + debt.amount, 0),
    attachments: attachments.map((attachment) => ({
      filename: attachment.fileName,
      path: attachment.filePath,
      contentType: attachment.mimeType,
      providerCode: consultation.provider.code,
      source: attachment.metadata?.source ?? "existing-guide"
    }))
  };
}

async function createArtifactDir() {
  const now = new Date();
  const dateFolder = now.toISOString().slice(0, 10);
  const timeFolder = now.toISOString().slice(11, 19).replaceAll(":", "");
  const target = path.resolve(process.cwd(), "storage", "smokes", "email-tax-dispatch", dateFolder, timeFolder);
  await fs.mkdir(target, { recursive: true });
  return target;
}

async function writeJson(target, value) {
  await fs.writeFile(target, JSON.stringify(value, null, 2), "utf8");
}

async function findLatestFile(root, fileName) {
  const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
  const matches = [];

  for (const entry of entries) {
    const fullPath = path.join(root, entry.name);
    if (entry.isDirectory()) {
      const nested = await findLatestFile(fullPath, fileName);
      if (nested) {
        matches.push(nested);
      }
    } else if (entry.isFile() && entry.name === fileName) {
      matches.push(fullPath);
    }
  }

  return matches.sort().at(-1) ?? null;
}

function maskDocument(value) {
  const digits = String(value ?? "").replace(/\D/g, "");
  if (digits.length === 14) {
    return `${digits.slice(0, 2)}.***.***/****-${digits.slice(-2)}`;
  }
  if (digits.length === 11) {
    return `${digits.slice(0, 3)}.***.***-${digits.slice(-2)}`;
  }
  return digits;
}

function formatDate(value) {
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo"
  }).format(new Date(value));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack || error.message : error);
  process.exitCode = 1;
});
