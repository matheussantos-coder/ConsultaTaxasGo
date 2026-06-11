const fs = require("node:fs/promises");
const fsSync = require("node:fs");
const path = require("node:path");
const { chromium } = requirePlaywright();

const REGISTRATION = "5211476";
const PORTAL_URL = "https://tributos.goiania.go.gov.br/PortalTributos/";
const OUTPUT_DIR = path.resolve(process.cwd(), "storage", "phase16-real-test");
const PROFILE_DIR = path.join(OUTPUT_DIR, "profile");
const SUMMARY_PATH = path.join(OUTPUT_DIR, "summary.json");
const TODAY = new Date("2026-06-01T12:00:00-03:00");

loadDotEnv(path.resolve(process.cwd(), ".env"));

async function main() {
  const extensionPath = resolveRequiredPath("NOPECHA_EXTENSION_PATH");
  const chromePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?.trim()
    || "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";

  await fs.rm(OUTPUT_DIR, { recursive: true, force: true });
  await fs.mkdir(OUTPUT_DIR, { recursive: true });
  await fs.mkdir(PROFILE_DIR, { recursive: true });

  const requests = [];
  const responses = [];
  const timeline = [];

  const context = await chromium.launchPersistentContext(PROFILE_DIR, {
    headless: false,
    executablePath: chromePath,
    ignoreHTTPSErrors: true,
    viewport: null,
    ignoreDefaultArgs: ["--no-startup-window"],
    args: [
      "--window-position=0,0",
      "--window-size=1440,960",
      "--start-maximized",
      "--disable-features=CalculateNativeWinOcclusion",
      "--disable-gpu",
      "--disable-software-rasterizer",
      "--no-first-run",
      "--no-default-browser-check",
      `--disable-extensions-except=${extensionPath}`,
      `--load-extension=${extensionPath}`
    ]
  });

  try {
    const page = context.pages()[0] || await context.newPage();
    context.on("request", (request) => {
      if (isRelevantUrl(request.url())) {
        requests.push({
          ts: Date.now(),
          url: request.url(),
          method: request.method(),
          resourceType: request.resourceType(),
          postData: safeLimit(request.postData() || "", 8000)
        });
      }
    });
    context.on("response", async (response) => {
      if (!isRelevantUrl(response.url())) {
        return;
      }
      let body = "";
      try {
        body = safeLimit(await response.text(), 12000);
      } catch {
        body = "";
      }
      responses.push({
        ts: Date.now(),
        url: response.url(),
        status: response.status(),
        contentType: response.headers()["content-type"] || "",
        body
      });
    });

    await page.goto(PORTAL_URL, { waitUntil: "domcontentloaded", timeout: 120000 });
    await page.bringToFront().catch(() => undefined);
    timeline.push({ step: "landing-opened", url: page.url() });

    await page.waitForSelector("#Input_InscricaoCadastral", { timeout: 120000 });
    await page.waitForFunction(() => {
      const select = document.querySelector("#Input_DataPagamento");
      return Boolean(select && select.querySelectorAll("option").length > 0);
    }, { timeout: 120000 });

    const dropdownState = await page.evaluate(() => {
      const select = document.querySelector("#Input_DataPagamento");
      const options = Array.from(select?.querySelectorAll("option") || []).map((option) => ({
        value: option.value.trim(),
        label: (option.textContent || "").trim()
      }));
      return {
        options,
        selectedValue: select?.value || ""
      };
    });

    const normalizedDates = dropdownState.options
      .map((option) => normalizeDate(option.value) || normalizeDate(option.label))
      .filter(Boolean);
    const futureDates = normalizedDates.filter((value) => parseDate(value) > TODAY);
    if (!futureDates.length) {
      throw new Error(`PortalTributos sem data futura valida no dropdown: ${JSON.stringify(dropdownState.options)}`);
    }

    const selectedDate = futureDates[0];
    await page.fill("#Input_InscricaoCadastral", REGISTRATION);
    await page.selectOption("#Input_DataPagamento", selectedDate);
    timeline.push({
      step: "future-date-selected",
      selectedDate,
      normalizedDates,
      futureDates
    });

    await fs.writeFile(path.join(OUTPUT_DIR, "before-submit.html"), await page.content(), "utf8");
    await page.screenshot({ path: path.join(OUTPUT_DIR, "before-submit.png"), fullPage: true });

    const extensionReadyWait = waitForExtensionBoot(context, 15000);
    const tokenInfo = await waitForTokenInSamePage(page, 180000);
    const serviceWorkers = await extensionReadyWait;
    timeline.push({
      step: "captcha-token-detected",
      source: tokenInfo.source,
      tokenLength: tokenInfo.token.length,
      waitMs: tokenInfo.waitMs,
      serviceWorkers
    });

    const popupPromise = context.waitForEvent("page", { timeout: 15000 }).catch(() => null);
    await page.getByRole("button", { name: /consultar/i }).click({ timeout: 15000 });
    const maybePopup = await popupPromise;
    const resultPage = maybePopup || page;
    await resultPage.waitForLoadState("domcontentloaded", { timeout: 120000 }).catch(() => undefined);
    await resultPage.waitForURL(/ListaDebitos/, { timeout: 120000 }).catch(() => undefined);

    const debtsPage = context.pages().find((candidate) => /ListaDebitos/i.test(candidate.url())) || resultPage;
    await debtsPage.bringToFront().catch(() => undefined);
    await debtsPage.waitForTimeout(4000);
    await fs.writeFile(path.join(OUTPUT_DIR, "debts-page.html"), await debtsPage.content(), "utf8");
    await debtsPage.screenshot({ path: path.join(OUTPUT_DIR, "debts-page.png"), fullPage: true });

    const debtsState = await debtsPage.evaluate(() => {
      const body = document.body?.innerText || "";
      const rows = Array.from(document.querySelectorAll("table tbody tr")).map((row) =>
        Array.from(row.querySelectorAll("td")).map((cell) => (cell.textContent || "").trim())
      );
      const checkboxes = Array.from(document.querySelectorAll('input[type="checkbox"]')).map((input) => ({
        id: input.id || "",
        checked: input.checked,
        disabled: input.disabled
      }));
      const buttons = Array.from(document.querySelectorAll("button,input[type='button'],input[type='submit'],a"))
        .map((node) => ({
          text: (node.textContent || node.value || "").trim(),
          tagName: node.tagName.toLowerCase()
        }))
        .filter((entry) => entry.text);
      return { body, rows, checkboxes, buttons };
    });

    const consultaDebitosResponse = responses.find((entry) => entry.url.includes("DataActionConsultaDebitos"));
    const consultaDebitoRequest = requests.find((entry) => entry.url.includes("ServiceAPIConsultaDebito"));

    const enabledCheckboxId = debtsState.checkboxes.find((entry) => !entry.disabled)?.id;
    if (!enabledCheckboxId) {
      throw new Error("ListaDebitos sem checkbox habilitado para emissao");
    }

    await debtsPage.locator(`#${enabledCheckboxId}`).check({ force: true });
    const duamPopupPromise = context.waitForEvent("page", { timeout: 20000 });
    await debtsPage.getByRole("button", { name: /gerar guia/i }).click({ timeout: 15000 });
    const duamPage = await duamPopupPromise;
    await duamPage.waitForLoadState("domcontentloaded", { timeout: 120000 }).catch(() => undefined);
    await duamPage.waitForTimeout(2000);
    await fs.writeFile(path.join(OUTPUT_DIR, "duam.html"), await duamPage.content(), "utf8");
    await duamPage.screenshot({ path: path.join(OUTPUT_DIR, "duam.png"), fullPage: true });

    const summary = {
      executedAt: new Date().toISOString(),
      absoluteDate: "2026-06-01",
      registration: REGISTRATION,
      extension: {
        loadedInConsultationContext: true,
        extensionPath,
        profileDir: PROFILE_DIR,
        serviceWorkers
      },
      dropdown: {
        options: dropdownState.options,
        normalizedDates,
        selectedDate,
        selectedDateIsFuture: parseDate(selectedDate) > TODAY,
        todayDate: "01/06/2026",
        source: "PORTALTRIBUTOS_DROPDOWN"
      },
      captcha: {
        solvedWithoutHuman: true,
        tokenLength: tokenInfo.token.length,
        source: tokenInfo.source,
        waitMs: tokenInfo.waitMs
      },
      consultation: {
        finalUrl: debtsPage.url(),
        listaDebitosReached: /ListaDebitos/i.test(debtsPage.url()),
        debtsRows: debtsState.rows,
        debtsBodyExcerpt: safeLimit(debtsState.body, 3000),
        dataActionConsultaDebitosResponseBody: consultaDebitosResponse?.body || null
      },
      emission: {
        consultaDebitoRequest: consultaDebitoRequest || null,
        scarrUrl: duamPage.url(),
        chave: extractChave(duamPage.url()),
        htmlCaptured: true
      },
      requests,
      responses,
      timeline
    };

    await fs.writeFile(SUMMARY_PATH, JSON.stringify(summary, null, 2), "utf8");
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    await context.close().catch(() => undefined);
  }
}

function resolveRequiredPath(envKey) {
  const raw = process.env[envKey]?.trim();
  if (!raw) {
    throw new Error(`${envKey} nao configurado`);
  }
  return path.resolve(raw);
}

function loadDotEnv(filePath) {
  if (!fsSync.existsSync(filePath)) {
    return;
  }

  const lines = fsSync.readFileSync(filePath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }
    const separatorIndex = trimmed.indexOf("=");
    if (separatorIndex === -1) {
      continue;
    }
    const key = trimmed.slice(0, separatorIndex).trim();
    const value = trimmed.slice(separatorIndex + 1).trim();
    if (!(key in process.env)) {
      process.env[key] = value;
    }
  }
}

function requirePlaywright() {
  const candidates = [
    "playwright",
    path.resolve(process.cwd(), "providers", "goiania", "node_modules", "playwright")
  ];

  for (const candidate of candidates) {
    try {
      return require(candidate);
    } catch {}
  }

  throw new Error("playwright nao encontrado nem na raiz nem em providers/goiania/node_modules");
}

function normalizeDate(value) {
  if (!value) {
    return null;
  }
  const trimmed = value.trim();
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(trimmed)) {
    return trimmed;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const [year, month, day] = trimmed.split("-");
    return `${day}/${month}/${year}`;
  }
  return null;
}

function parseDate(value) {
  const [day, month, year] = value.split("/").map(Number);
  return new Date(year, month - 1, day, 12, 0, 0, 0);
}

function safeLimit(value, maxLength) {
  if (value.length <= maxLength) {
    return value;
  }
  return `${value.slice(0, maxLength)}...[truncated]`;
}

function isRelevantUrl(url) {
  return /DataActionConsultaDatasPagamento|ServiceAPIValidarReCaptcha|DataActionConsultaDebitos|ServiceAPIConsultaDebito|GeraChaveDebito|scarr32010s2/i.test(url);
}

async function waitForExtensionBoot(context, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const count = context.serviceWorkers().length;
    if (count > 0) {
      return count;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return context.serviceWorkers().length;
}

async function waitForTokenInSamePage(page, timeoutMs) {
  const startedAt = Date.now();
  const initial = await readTokenState(page);
  while (Date.now() - startedAt < timeoutMs) {
    const state = await readTokenState(page);
    if (state.token && state.token.length >= 32 && state.token !== initial.token) {
      return {
        ...state,
        waitMs: Date.now() - startedAt
      };
    }
    await page.waitForTimeout(1000);
  }
  throw new Error("NopeCHA nao gerou token no mesmo contexto da consulta");
}

async function readTokenState(page) {
  return page.evaluate(() => {
    const textarea = document.querySelector('[name="g-recaptcha-response"]');
    const textareaToken = textarea?.value?.trim() || "";
    const grecaptchaToken =
      typeof window !== "undefined" &&
      typeof window.grecaptcha?.getResponse === "function"
        ? (window.grecaptcha.getResponse() || "").trim()
        : "";
    return {
      token: grecaptchaToken || textareaToken,
      source: grecaptchaToken ? "grecaptcha.getResponse" : "textarea"
    };
  });
}

function extractChave(url) {
  const parsed = new URL(url);
  return parsed.searchParams.get("chave");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
