const test = require("node:test");
const assert = require("node:assert/strict");

const { dockerExecNode } = require("../helpers/fase02-test-utils.cjs");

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
