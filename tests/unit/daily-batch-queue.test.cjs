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

const { DailyBatchQueueService } = require("../../apps/fiscal-worker/src/queues/daily-batch.queue.ts");

test("registerRepeatable nao persiste dryRun no template do repeat job", async () => {
  const calls = [];
  const queueStub = {
    upsertJobScheduler: async (schedulerId, repeat, template) => {
      calls.push({ schedulerId, repeat, template });
      return {};
    },
    getJobSchedulers: async () => ([]),
    close: async () => {}
  };

  const service = Object.create(DailyBatchQueueService.prototype);
  service.queue = queueStub;
  service.repeatableJobs = async () => [];

  await service.registerRepeatable();

  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].template.data, {
    trigger: "scheduled"
  });
  assert.equal(Object.prototype.hasOwnProperty.call(calls[0].template.data, "dryRun"), false);
});
