const fs = require("node:fs");
const path = require("node:path");
const { PrismaClient, ProviderStatus, WorkspaceStatus } = require("@prisma/client");

loadLocalEnvIfNeeded();
applyLocalComposeDatabaseFallback();
normalizeDockerDatabaseUrlForHost();

const prisma = new PrismaClient();

async function main() {
  const tenant = await prisma.tenant.upsert({
    where: {
      slug: "foundation-tenant"
    },
    update: {
      name: "Foundation Tenant"
    },
    create: {
      id: "11111111-1111-1111-1111-111111111111",
      slug: "foundation-tenant",
      name: "Foundation Tenant"
    }
  });

  await prisma.workspace.upsert({
    where: {
      tenantId_slug: {
        tenantId: tenant.id,
        slug: "core-platform"
      }
    },
    update: {
      name: "Core Platform",
      status: WorkspaceStatus.ACTIVE
    },
    create: {
      id: "22222222-2222-2222-2222-222222222222",
      tenantId: tenant.id,
      slug: "core-platform",
      name: "Core Platform",
      status: WorkspaceStatus.ACTIVE
    }
  });

  await prisma.provider.upsert({
    where: {
      code: "goiania"
    },
    update: {
      name: "Goiânia",
      status: ProviderStatus.ACTIVE
    },
    create: {
      id: "33333333-3333-3333-3333-333333333333",
      code: "goiania",
      name: "Goiânia",
      status: ProviderStatus.ACTIVE
    }
  });

  await prisma.provider.upsert({
    where: {
      code: "aparecida"
    },
    update: {
      name: "Aparecida de Goiânia",
      status: ProviderStatus.ACTIVE,
      configuration: aparecidaConfiguration()
    },
    create: {
      id: "33333333-3333-3333-3333-333333333334",
      code: "aparecida",
      name: "Aparecida de Goiânia",
      status: ProviderStatus.ACTIVE,
      configuration: aparecidaConfiguration()
    }
  });

  await prisma.taxpayer.upsert({
    where: {
      tenantId_document_documentType: {
        tenantId: tenant.id,
        document: "00000000000191",
        documentType: "CNPJ"
      }
    },
    update: {
      name: "Empresa Foundation"
    },
    create: {
      id: "44444444-4444-4444-4444-444444444444",
      tenantId: tenant.id,
      document: "00000000000191",
      documentType: "CNPJ",
      name: "Empresa Foundation"
    }
  });

  const [tenantCount, workspaceCount, providerCount] = await Promise.all([
    prisma.tenant.count(),
    prisma.workspace.count({
      where: {
        tenantId: tenant.id
      }
    }),
    prisma.provider.count({
      where: {
        code: {
          in: ["goiania", "aparecida"]
        },
        status: ProviderStatus.ACTIVE
      }
    })
  ]);

  console.log(JSON.stringify({
    status: "seeded",
    tenantCount,
    workspaceCount,
    activeRequiredProviders: providerCount
  }));
}

function aparecidaConfiguration() {
  return {
    supportsDebtSearch: true,
    supportsGuideGeneration: true,
    guideGenerationMode: "browser-assisted",
    supportsPix: true,
    supportsPdfDownload: true
  };
}

function loadLocalEnvIfNeeded() {
  if (process.env.DATABASE_URL) {
    return;
  }

  const envPath = path.resolve(__dirname, "..", ".env");
  if (!fs.existsSync(envPath)) {
    return;
  }

  const envFile = fs.readFileSync(envPath, "utf8");
  for (const line of envFile.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || !trimmed.includes("=")) {
      continue;
    }

    const separatorIndex = trimmed.indexOf("=");
    const key = trimmed.slice(0, separatorIndex).trim();
    const value = unquoteEnvValue(trimmed.slice(separatorIndex + 1).trim());
    if (key && process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

function unquoteEnvValue(value) {
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1);
  }

  return value;
}

function applyLocalComposeDatabaseFallback() {
  if (process.env.DATABASE_URL) {
    return;
  }

  process.env.DATABASE_URL = buildDatabaseUrl({
    host: process.env.POSTGRES_HOST || "localhost",
    port: process.env.POSTGRES_PORT || "5432",
    database: process.env.POSTGRES_DB || "fiscal_gateway",
    user: process.env.POSTGRES_USER || "postgres",
    password: process.env.POSTGRES_PASSWORD || "postgres"
  });
}

function buildDatabaseUrl({ host, port, database, user, password }) {
  return `postgresql://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}:${port}/${encodeURIComponent(database)}`;
}

function normalizeDockerDatabaseUrlForHost() {
  if (!process.env.DATABASE_URL || fs.existsSync("/.dockerenv")) {
    return;
  }

  try {
    const databaseUrl = new URL(process.env.DATABASE_URL);
    if (databaseUrl.hostname !== "postgres") {
      return;
    }

    databaseUrl.hostname = "127.0.0.1";
    process.env.DATABASE_URL = databaseUrl.toString();
  } catch {
    return;
  }
}

main()
  .catch((error) => {
    console.error(error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
