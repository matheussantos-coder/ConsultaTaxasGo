import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";

type JsonRecord = Record<string, unknown>;

function loadEnvFile() {
  const envPath = path.resolve(process.cwd(), ".env");
  if (!fs.existsSync(envPath)) {
    return;
  }

  const source = fs.readFileSync(envPath, "utf8");
  for (const rawLine of source.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }

    const separatorIndex = line.indexOf("=");
    if (separatorIndex <= 0) {
      continue;
    }

    const key = line.slice(0, separatorIndex).trim();
    if (!key || process.env[key] !== undefined) {
      continue;
    }

    let value = line.slice(separatorIndex + 1).trim();
    if (
      (value.startsWith("\"") && value.endsWith("\"")) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1).trim();
    }

    process.env[key] = value;
  }
}

function asRecord(value: unknown): JsonRecord {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as JsonRecord) : {};
}

function run(command: string, args: string[]) {
  try {
    const stdout = execFileSync(command, args, {
      cwd: process.cwd(),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"]
    });
    return {
      ok: true,
      stdout: stdout.trim()
    };
  } catch (error) {
    const details = asRecord(error);
    return {
      ok: false,
      stdout: String(details.stdout ?? "").trim(),
      stderr: String(details.stderr ?? "").trim(),
      message: error instanceof Error ? error.message : String(error)
    };
  }
}

async function main() {
  loadEnvFile();

  const requireFromAdmin = createRequire(path.resolve(process.cwd(), "apps", "fiscal-admin", "package.json"));
  const { chromium } = requireFromAdmin("playwright") as typeof import("playwright");

  const portalUrl = process.env.GOIANIA_PROVIDER_PORTAL_URL?.trim()
    || "https://tributos.goiania.go.gov.br/PortalTributos/";
  const artifactRoot = path.resolve(process.cwd(), "storage", "smokes", "goiania-provider-readiness");
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const artifactDir = path.join(artifactRoot, stamp);
  fs.mkdirSync(artifactDir, { recursive: true });

  const dockerPs = run("docker", ["compose", "ps", "--format", "json"]);
  const queueAudit = run("docker", [
    "compose",
    "exec",
    "-T",
    "redis",
    "redis-cli",
    "--raw",
    "INFO",
    "server"
  ]);
  const workerAudit = run("docker", [
    "compose",
    "exec",
    "-T",
    "worker",
    "sh",
    "-lc",
    "echo DISPLAY=$DISPLAY; ls -la /tmp/.X* 2>/dev/null || true; ps aux | grep -E 'Xvfb|chrome|chromium|playwright' | grep -v grep || true"
  ]);
  const workerLogs = run("docker", [
    "compose",
    "logs",
    "worker",
    "--since",
    "20m"
  ]);

  const browser = await chromium.launch({
    headless: true
  });

  let gotoOk = false;
  let screenshotOk = false;
  let finalUrl: string | null = null;
  let title: string | null = null;
  let captchaDetected = false;
  let pageTextPreview = "";
  let browserError: string | null = null;

  try {
    const page = await browser.newPage({
      viewport: { width: 1440, height: 960 }
    });
    await page.goto(portalUrl, {
      waitUntil: "domcontentloaded",
      timeout: 30000
    });
    gotoOk = true;
    finalUrl = page.url();
    title = await page.title();
    const pageText = await page.locator("body").innerText({ timeout: 10000 }).catch(() => "");
    pageTextPreview = pageText.replace(/\s+/g, " ").slice(0, 800);
    captchaDetected = /recaptcha|captcha/i.test(pageTextPreview)
      || await page.locator("iframe[src*='recaptcha'], .g-recaptcha, textarea[name='g-recaptcha-response']").count() > 0;
    await page.screenshot({
      path: path.join(artifactDir, "portal-readiness.png"),
      fullPage: true,
      timeout: 30000
    });
    screenshotOk = true;
  } catch (error) {
    browserError = error instanceof Error ? error.message : String(error);
  } finally {
    await browser.close();
  }

  const workerLogsText = `${workerLogs.stdout}\n${workerLogs.stderr ?? ""}`;
  const recentGotoTimeout = /page\.goto: Timeout/i.test(workerLogsText);
  const recentScreenshotTimeout = /page\.screenshot: Timeout/i.test(workerLogsText);
  const xvfbReady = /Xvfb :99/i.test(workerAudit.stdout) && /\/tmp\/\.X11-unix\/.*X99| X99\b/i.test(workerAudit.stdout);
  const hasStaleLockOnly = /\.X99-lock/i.test(workerAudit.stdout) && !/Xvfb :99/i.test(workerAudit.stdout);

  const stable =
    gotoOk
    && screenshotOk
    && xvfbReady
    && !hasStaleLockOnly
    && !recentGotoTimeout
    && !recentScreenshotTimeout;

  const result = {
    generatedAt: new Date().toISOString(),
    portalUrl,
    stable,
    classification: stable ? "READY" : "GOIANIA_PROVIDER_NOT_STABLE_FOR_CANDIDATE_SEARCH",
    checks: {
      portalOpened: gotoOk,
      initialNavigationWorks: gotoOk,
      screenshotWorks: screenshotOk,
      captchaStateExpected: captchaDetected,
      xvfbReady,
      staleXvfbLockDetected: hasStaleLockOnly,
      recentGotoTimeout,
      recentScreenshotTimeout
    },
    browser: {
      finalUrl,
      title,
      captchaDetected,
      pageTextPreview,
      error: browserError
    },
    docker: {
      ps: dockerPs.stdout,
      redisInfo: queueAudit.stdout,
      workerAudit: workerAudit.stdout
    }
  };

  fs.writeFileSync(path.join(artifactDir, "readiness-result.json"), `${JSON.stringify(result, null, 2)}\n`, "utf8");
  console.log(JSON.stringify(result, null, 2));

  if (!stable) {
    process.exitCode = 1;
  }
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
