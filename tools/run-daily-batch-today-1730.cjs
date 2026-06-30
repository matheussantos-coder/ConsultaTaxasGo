const fs = require("node:fs");
const path = require("node:path");
const cp = require("node:child_process");

const TASK_TIMEZONE = "America/Sao_Paulo";
const TARGET_DATE = "2026-06-28";
const TARGET_TIME = "17:30";
const TARGET_ISO_OFFSET = "-03:00";
const CONTAINER_NAME = "fiscal-worker";
const REQUIRED_ENV = {
  EMAIL_TEST_MODE: "true",
  EMAIL_ALLOW_REAL_RECIPIENTS: "false"
};

function main() {
  const envFile = loadEnvFile(path.resolve(process.cwd(), ".env"));
  validateEnv(envFile);

  const now = new Date();
  const targetAt = new Date(`${TARGET_DATE}T${TARGET_TIME}:00${TARGET_ISO_OFFSET}`);

  if (now.getTime() < targetAt.getTime()) {
    console.log(JSON.stringify({
      ok: false,
      reason: "TOO_EARLY",
      now: now.toISOString(),
      targetAt: targetAt.toISOString(),
      timezone: TASK_TIMEZONE
    }, null, 2));
    process.exit(2);
  }

  const queueState = inspectDailyBatchQueue();
  if (queueState.active > 0) {
    console.log(JSON.stringify({
      ok: false,
      reason: "ACTIVE_BATCH_FOUND",
      queue: queueState.queue,
      active: queueState.active,
      waiting: queueState.waiting,
      delayed: queueState.delayed,
      checkedAt: new Date().toISOString(),
      timezone: TASK_TIMEZONE
    }, null, 2));
    process.exit(3);
  }

  const command = [
    "exec",
    CONTAINER_NAME,
    "node",
    "tools/run-daily-tax-batch-now.cjs",
    "--dry-run",
    "--force"
  ];
  const result = run("docker", command);
  const payload = tryParseJson(result.stdout);

  console.log(JSON.stringify({
    ok: true,
    triggeredAt: new Date().toISOString(),
    timezone: TASK_TIMEZONE,
    command: `docker ${command.join(" ")}`,
    result: payload ?? result.stdout.trim()
  }, null, 2));
}

function validateEnv(env) {
  for (const [key, expected] of Object.entries(REQUIRED_ENV)) {
    const actual = String(env[key] ?? process.env[key] ?? "").trim().toLowerCase();
    if (actual !== expected) {
      throw new Error(`${key} must be ${expected}; received ${actual || "<empty>"}`);
    }
  }
}

function inspectDailyBatchQueue() {
  const script = [
    "const fs=require('node:fs');",
    "const {Queue}=require('/app/apps/fiscal-worker/node_modules/bullmq');",
    "const IORedis=require('/app/apps/fiscal-worker/node_modules/ioredis');",
    "const c=new IORedis(process.env.REDIS_URL,{maxRetriesPerRequest:null});",
    "const q=new Queue(process.env.DAILY_BATCH_QUEUE_NAME||'daily-tax-batch',{connection:c});",
    "(async()=>{",
    "const counts=await q.getJobCounts('waiting','active','completed','failed','delayed');",
    "console.log(JSON.stringify({queue:q.name,...counts}));",
    "await q.close();",
    "await c.quit();",
    "})().catch(async(error)=>{",
    "console.error(error);",
    "try{await q.close();await c.quit();}catch{}",
    "process.exit(1);",
    "});"
  ].join("");

  const result = run("docker", ["exec", CONTAINER_NAME, "node", "-e", script]);
  const payload = tryParseJson(result.stdout);
  if (!payload || typeof payload.active !== "number") {
    throw new Error("Unable to inspect daily-tax-batch queue state");
  }
  return payload;
}

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) {
    return {};
  }

  const content = fs.readFileSync(filePath, "utf8");
  return content.split(/\r?\n/u).reduce((acc, line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      return acc;
    }
    const separator = trimmed.indexOf("=");
    if (separator <= 0) {
      return acc;
    }
    const key = trimmed.slice(0, separator).trim();
    let value = trimmed.slice(separator + 1).trim();
    value = value.replace(/^['"]|['"]$/gu, "");
    acc[key] = value;
    return acc;
  }, {});
}

function run(command, args) {
  const result = cp.spawnSync(command, args, {
    cwd: process.cwd(),
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"]
  });

  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed: ${(result.stderr || result.stdout || "").trim()}`);
  }

  return result;
}

function tryParseJson(value) {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

main();
