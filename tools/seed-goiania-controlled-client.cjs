const { PrismaClient, ClientContactRole, ClientDocumentType, ClientProviderAccountStatus, ClientStatus } = require("@prisma/client");

async function main() {
  const registration = String(process.env.GOIANIA_TEST_REGISTRATION ?? "").trim();
  if (!registration) {
    console.log(JSON.stringify({
      status: "BLOCKED_GOIANIA_TEST_REGISTRATION_MISSING",
      message: "Defina GOIANIA_TEST_REGISTRATION antes de criar ou reutilizar o cliente controlado de Goiania."
    }, null, 2));
    process.exit(2);
  }

  const testRecipient = String(process.env.EMAIL_TEST_RECIPIENT ?? "").trim();
  if (!testRecipient) {
    throw new Error("EMAIL_TEST_RECIPIENT_MISSING");
  }

  const prisma = new PrismaClient();
  try {
    const normalizedRegistration = normalizeDigits(registration);
    const maskedRegistration = maskValue(registration);
    const provider = await prisma.provider.findFirst({
      where: { code: "goiania", status: "ACTIVE" }
    });
    if (!provider) {
      throw new Error("GOIANIA_PROVIDER_NOT_FOUND");
    }

    const baselineClient = await prisma.client.findFirst({
      where: { status: "ACTIVE" },
      orderBy: { createdAt: "asc" }
    });
    if (!baselineClient) {
      throw new Error("BASELINE_CLIENT_NOT_FOUND");
    }

    const document = deriveControlDocument(normalizedRegistration);
    const existingAccount = await prisma.clientProviderAccount.findFirst({
      where: {
        providerId: provider.id,
        municipalRegistration: registration,
        status: ClientProviderAccountStatus.ACTIVE
      },
      include: {
        client: {
          include: {
            contacts: true
          }
        }
      }
    });

    let reused = Boolean(existingAccount);
    let client = existingAccount?.client ?? null;
    if (!client) {
      client = await prisma.client.findFirst({
        where: {
          tenantId: baselineClient.tenantId,
          workspaceId: baselineClient.workspaceId,
          OR: [
            { document, documentType: ClientDocumentType.CNPJ },
            { name: "Cliente Controlado Goiania" }
          ]
        },
        include: { contacts: true }
      });
    }

    if (!client) {
      client = await prisma.client.create({
        data: {
          tenantId: baselineClient.tenantId,
          workspaceId: baselineClient.workspaceId,
          name: "Cliente Controlado Goiania",
          document,
          documentType: ClientDocumentType.CNPJ,
          status: ClientStatus.ACTIVE,
          metadata: {
            phone: "62999999999",
            receivesTaxEmails: true,
            primaryEmail: testRecipient
          }
        },
        include: { contacts: true }
      });
    } else {
      await prisma.client.update({
        where: { id: client.id },
        data: {
          status: ClientStatus.ACTIVE,
          metadata: {
            ...asObject(client.metadata),
            phone: "62999999999",
            receivesTaxEmails: true,
            primaryEmail: testRecipient
          }
        }
      });
      client = await prisma.client.findUnique({
        where: { id: client.id },
        include: { contacts: true }
      });
    }

    const contact = await prisma.clientContact.upsert({
      where: {
        clientId_email: {
          clientId: client.id,
          email: testRecipient
        }
      },
      update: {
        name: "Contato Controlado Goiania",
        role: ClientContactRole.FINANCE,
        isPrimary: true,
        isBilling: true,
        isActive: true,
        metadata: {
          receivesTaxEmails: true
        }
      },
      create: {
        clientId: client.id,
        email: testRecipient,
        name: "Contato Controlado Goiania",
        role: ClientContactRole.FINANCE,
        isPrimary: true,
        isBilling: true,
        isActive: true,
        metadata: {
          receivesTaxEmails: true
        }
      }
    });

    const providerAccount = await prisma.clientProviderAccount.upsert({
      where: {
        tenantId_workspaceId_providerId_municipalRegistration: {
          tenantId: client.tenantId,
          workspaceId: client.workspaceId,
          providerId: provider.id,
          municipalRegistration: registration
        }
      },
      update: {
        clientId: client.id,
        status: ClientProviderAccountStatus.ACTIVE,
        metadata: {
          providerCode: "goiania",
          providerIdentifier: registration,
          identifierType: "inscricao_municipal"
        }
      },
      create: {
        tenantId: client.tenantId,
        workspaceId: client.workspaceId,
        clientId: client.id,
        providerId: provider.id,
        municipalRegistration: registration,
        status: ClientProviderAccountStatus.ACTIVE,
        metadata: {
          providerCode: "goiania",
          providerIdentifier: registration,
          identifierType: "inscricao_municipal"
        }
      }
    });

    console.log(JSON.stringify({
      status: "GOIANIA_CONTROLLED_CLIENT_READY",
      reused,
      client: {
        id: client.id,
        name: client.name,
        document: maskValue(client.document),
        status: ClientStatus.ACTIVE
      },
      contact: {
        id: contact.id,
        email: maskEmail(contact.email),
        isActive: contact.isActive,
        receivesTaxEmails: asObject(contact.metadata).receivesTaxEmails !== false
      },
      providerAccount: {
        id: providerAccount.id,
        providerCode: "goiania",
        providerIdentifier: maskedRegistration,
        status: providerAccount.status
      }
    }, null, 2));
  } finally {
    await prisma.$disconnect();
  }
}

function asObject(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function normalizeDigits(value) {
  return String(value ?? "").replace(/\D/g, "");
}

function maskValue(value) {
  const text = String(value ?? "");
  const digits = normalizeDigits(text);
  if (digits.length <= 4) {
    return text ? `${digits.slice(0, 1)}***` : "***";
  }
  return `${digits.slice(0, 2)}***${digits.slice(-2)}`;
}

function maskEmail(value) {
  const [local, domain] = String(value ?? "").split("@");
  if (!local || !domain) {
    return "***";
  }
  const visible = local.length <= 2 ? local.slice(0, 1) : local.slice(0, 2);
  return `${visible}***@${domain}`;
}

function deriveControlDocument(normalizedRegistration) {
  const base = `99${normalizedRegistration.padStart(10, "0").slice(-10)}`;
  const firstDigit = calculateCnpjDigit(base, [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  const secondDigit = calculateCnpjDigit(`${base}${firstDigit}`, [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  return `${base}${firstDigit}${secondDigit}`;
}

function calculateCnpjDigit(value, weights) {
  const digits = String(value).split("").map(Number);
  const total = digits.reduce((sum, digit, index) => sum + digit * weights[index], 0);
  const remainder = total % 11;
  return remainder < 2 ? 0 : 11 - remainder;
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
