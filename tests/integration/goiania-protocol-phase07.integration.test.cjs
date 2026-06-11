const test = require("node:test");
const assert = require("node:assert/strict");

const {
  GoianiaHttpClientPrototypeService,
  GoianiaResponseDiffService
} = require("../../providers/goiania/dist/index.js");

function createRuntimeStub() {
  return {
    protocolSteps: [],
    diffs: [],
    async persistProtocolStep(_context, input) {
      this.protocolSteps.push(input);
      return {
        id: `step-${this.protocolSteps.length}`,
        consultationId: "consultation-1",
        providerCode: "goiania",
        createdAt: new Date().toISOString(),
        ...input
      };
    },
    async persistResponseDiff(_context, input) {
      this.diffs.push(input);
      return {
        id: `diff-${this.diffs.length}`,
        consultationId: "consultation-1",
        providerCode: "goiania",
        createdAt: new Date().toISOString(),
        ...input
      };
    }
  };
}

test("GoianiaHttpClientPrototypeService parses due date JSON responses", () => {
  const runtime = createRuntimeStub();
  const service = new GoianiaHttpClientPrototypeService(runtime);

  const parsed = service.parseDueDateResponse('["2026-05-29","2026-06-01","invalid"]');
  assert.deepEqual(parsed, ["2026-05-29", "2026-06-01"]);
});

test("GoianiaResponseDiffService persists structural differences between responses", async () => {
  const runtime = createRuntimeStub();
  const service = new GoianiaResponseDiffService(runtime);

  const diff = await service.compareAndPersist(
    {
      consultationId: "consultation-1",
      tenantId: "tenant-1",
      workspaceId: "workspace-1",
      providerId: "provider-1",
      providerCode: "goiania",
      municipalRegistration: "1234567",
      correlationId: "corr-1",
      retryCount: 0
    },
    {
      diffKey: "captcha-study",
      leftSource: "missing-captcha",
      rightSource: "invalid-captcha",
      leftHtml: "<html><title>A</title><body>captcha</body></html>",
      rightHtml: "<html><title>B</title><body>descricao do tributo</body></html>"
    }
  );

  assert.equal(diff.status, "DIFFERENT");
  assert.equal(runtime.diffs.length, 1);
  assert.equal(runtime.diffs[0].diffKey, "captcha-study");
});
