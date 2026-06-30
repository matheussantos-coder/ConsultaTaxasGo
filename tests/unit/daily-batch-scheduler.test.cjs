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

const { DailyBatchScheduler } = require("../../apps/fiscal-worker/src/schedulers/daily-batch.scheduler.ts");

test("scheduler nao registra job quando DAILY_BATCH_ENABLED=false", async () => {
  const previous = process.env.DAILY_BATCH_ENABLED;
  process.env.DAILY_BATCH_ENABLED = "false";
  let called = false;
  const scheduler = new DailyBatchScheduler(
    { async registerRepeatable() { called = true; } },
    { async writeSchedulerStatus() {} }
  );
  await scheduler.start();
  assert.equal(called, false);
  process.env.DAILY_BATCH_ENABLED = previous;
});

test("scheduler registra repeatable job quando DAILY_BATCH_ENABLED=true", async () => {
  const previous = process.env.DAILY_BATCH_ENABLED;
  process.env.DAILY_BATCH_ENABLED = "true";
  let called = false;
  const scheduler = new DailyBatchScheduler(
    { async registerRepeatable() { called = true; } },
    { async writeSchedulerStatus() {} }
  );
  await scheduler.start();
  assert.equal(called, true);
  process.env.DAILY_BATCH_ENABLED = previous;
});
