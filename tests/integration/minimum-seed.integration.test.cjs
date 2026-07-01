const test = require("node:test");
const assert = require("node:assert/strict");

const { createDemoToken, dockerExecNode, fetchJson } = require("../helpers/fase02-test-utils.cjs");

test("minimum tenant workspace and providers exist", () => {
  const result = JSON.parse(
    dockerExecNode(`
      const { PrismaClient, ProviderStatus, WorkspaceStatus } = require('@prisma/client');
      const prisma = new PrismaClient();
      async function main() {
        const tenant = await prisma.tenant.findUnique({
          where: { slug: 'foundation-tenant' }
        });
        const workspace = tenant ? await prisma.workspace.findUnique({
          where: {
            tenantId_slug: {
              tenantId: tenant.id,
              slug: 'core-platform'
            }
          }
        }) : null;
        const providers = await prisma.provider.findMany({
          where: {
            code: { in: ['goiania', 'aparecida'] },
            status: ProviderStatus.ACTIVE
          },
          select: { code: true }
        });
        console.log(JSON.stringify({
          tenant: Boolean(tenant),
          workspace: Boolean(workspace && workspace.status === WorkspaceStatus.ACTIVE),
          providers: providers.map((provider) => provider.code).sort()
        }));
      }
      main().finally(() => prisma.$disconnect());
    `)
  );

  assert.equal(result.tenant, true);
  assert.equal(result.workspace, true);
  assert.deepEqual(result.providers, ["aparecida", "goiania"]);
});

test("operations summary exposes daily batch state", async () => {
  const batchId = `batch-summary-${Date.now()}`;
  const scheduledFor = new Date(Date.now() + 60000).toISOString();

  dockerExecNode(`
    const { PrismaClient, DailyBatchRunStatus, DailyBatchItemStatus } = require('@prisma/client');
    const prisma = new PrismaClient();
    async function main() {
      const tenant = await prisma.tenant.findUnique({ where: { slug: 'foundation-tenant' } });
      const workspace = await prisma.workspace.findUnique({
        where: { tenantId_slug: { tenantId: tenant.id, slug: 'core-platform' } }
      });
      const provider = await prisma.provider.findUnique({ where: { code: 'aparecida' } });
      const client = await prisma.client.findFirst({
        where: { tenantId: tenant.id, workspaceId: workspace.id, status: 'ACTIVE' },
        orderBy: { createdAt: 'asc' }
      });
      const fallbackClient = client ?? await prisma.client.create({
        data: {
          tenantId: tenant.id,
          workspaceId: workspace.id,
          name: 'Cliente Integracao Summary',
          document: String(Date.now()).padStart(14, '0').slice(-14),
          documentType: 'CNPJ',
          status: 'ACTIVE',
          metadata: { integration: true }
        }
      });
      await prisma.dailyBatchRun.create({
        data: {
          id: '${batchId}',
          tenantId: tenant.id,
          workspaceId: workspace.id,
          scheduledFor: new Date('${scheduledFor}'),
          status: DailyBatchRunStatus.RUNNING,
          provider: 'aparecida,goiania',
          city: 'Aparecida de Goiânia -> Goiânia',
          totalItems: 1,
          manualReviewCount: 1,
          pendingCount: 0,
          items: {
            create: {
              tenantId: tenant.id,
              workspaceId: workspace.id,
              clientId: fallbackClient.id,
              providerId: provider.id,
              provider: 'aparecida',
              city: 'Aparecida de Goiânia',
              status: DailyBatchItemStatus.MANUAL_REVIEW_REQUIRED,
              errorCode: 'INTEGRATION_TEST',
              errorMessage: 'Erro seguro de integracao',
              attempts: 1,
              manualReviewRequired: true
            }
          }
        }
      });
    }
    main().finally(() => prisma.$disconnect());
  `);

  const token = await createDemoToken();
  const summary = await fetchJson("/api/v1/operations/summary", {
    headers: {
      authorization: `Bearer ${token}`
    }
  });

  assert.ok(Array.isArray(summary.dailyBatches));
  const batch = summary.dailyBatches.find((item) => item.id === batchId);
  assert.ok(batch, "expected daily batch in operations summary");
  assert.equal(batch.manualReviewCount, 1);
  assert.equal(batch.manualReviewItems[0].errorCode, "INTEGRATION_TEST");
});
