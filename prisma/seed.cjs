const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { spawnSync } = require("node:child_process");

const sql = readFileSync(join(__dirname, "seed.sql"), "utf8");

const result = spawnSync(
  "docker",
  ["exec", "-i", "fiscal-postgres", "psql", "-U", "fiscal_user", "-d", "fiscal_gateway"],
  {
    input: sql,
    stdio: ["pipe", "pipe", "pipe"],
    encoding: "utf8"
  }
);

if (result.status !== 0) {
  process.stderr.write(result.stderr);
  process.exit(result.status ?? 1);
}

process.stdout.write(result.stdout);
