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

function prismaStub() {
  return {
    client: {
      count: async () => 1,
      findMany: async () => [],
      findFirst: async () => null,
      create: async ({ data }) => ({ id: "client-1", ...data }),
      update: async ({ data }) => ({ id: "client-1", ...data })
    },
    provider: {
      count: async () => 2,
      findMany: async () => [{ id: "provider-1", code: "aparecida", name: "Aparecida", status: "ACTIVE" }],
      findFirst: async () => ({ id: "provider-1", code: "aparecida", name: "Aparecida", status: "ACTIVE" })
    },
    consultation: {
      count: async () => 0,
      findFirst: async () => null,
      findMany: async () => [],
      create: async ({ data }) => ({
        id: "consultation-1",
        ...data,
        provider: { code: "aparecida", name: "Aparecida" },
        normalizedDebts: [],
        emailDispatches: [],
        executionEvents: []
      })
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
      findFirst: async () => null,
      create: async ({ data }) => ({ id: "account-1", ...data }),
      update: async ({ data }) => ({ id: "account-1", ...data })
    },
    executionEvent: {
      findMany: async () => []
    },
    $transaction: async (callback) => callback({
      client: {
        create: async ({ data }) => ({ id: "client-1", ...data })
      },
      clientContact: {
        create: async ({ data }) => ({ id: "contact-1", ...data })
      },
      clientProviderAccount: {
        create: async ({ data }) => ({ id: "account-1", ...data })
      }
    })
  };
}

test("OperationService bloqueia cadastro sem contato ativo para receber taxas", async () => {
  const service = new OperationService(prismaStub(), { create: async () => ({ id: "consultation-1" }) });
  await assert.rejects(
    () => service.createClient({
      name: "Cliente Teste",
      document: "11222333000181",
      documentType: "CNPJ",
      email: "financeiro@cliente.com",
      contacts: [
        {
          email: "financeiro@cliente.com",
          role: "FINANCE",
          isActive: false,
          receivesTaxEmails: false
        }
      ]
    }, {
      tenantId: "tenant-1",
      workspaceId: "workspace-1"
    }),
    BadRequestException
  );
});

test("OperationService retorna providers operacionais com label esperado", async () => {
  const service = new OperationService(prismaStub(), { create: async () => ({ id: "consultation-1" }) });
  const providers = await service.getProviders();
  assert.equal(providers[0].identifierLabel, "CNPJ/CPF do contribuinte");
});
