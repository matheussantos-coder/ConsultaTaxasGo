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

const { EmailDispatchProcessor } = require("../../apps/fiscal-worker/src/processors/email-dispatch.processor.ts");

test("EmailDispatchProcessor marca dispatch enviado", async () => {
  const processor = new EmailDispatchProcessor(
    {
      async post() {
        return {
          sent: true,
          consultation: { id: "consultation-1", providerCode: "aparecida" },
          client: { name: "Cliente Teste" }
        };
      }
    },
    { async sendAlert() {} }
  );

  const result = await processor.process({
    data: {
      consultationId: "consultation-1",
      tenantId: "tenant-1",
      workspaceId: "workspace-1",
      trigger: "daily-batch",
      dryRun: true
    }
  });

  assert.equal(result.status, "EMAIL_DISPATCH_SENT");
});

test("EmailDispatchProcessor bloqueia sem contato ativo", async () => {
  let alertCode = null;
  const processor = new EmailDispatchProcessor(
    {
      async post() {
        return {
          sent: false,
          reason: "CLIENT_CONTACT_NOT_FOUND",
          consultation: { id: "consultation-1", providerCode: "goiania" },
          client: { name: "Cliente Teste" }
        };
      }
    },
    { async sendAlert(input) { alertCode = input.code; } }
  );

  const result = await processor.process({
    data: {
      consultationId: "consultation-1",
      tenantId: "tenant-1",
      workspaceId: "workspace-1",
      trigger: "daily-batch",
      dryRun: true
    }
  });

  assert.equal(result.status, "EMAIL_DISPATCH_SKIPPED_NO_ACTIVE_CONTACT");
  assert.equal(alertCode, "CLIENT_CONTACT_NOT_FOUND");
});
