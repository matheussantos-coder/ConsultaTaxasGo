import { mkdir, mkdtemp, rm } from "fs/promises";
import { execFile } from "child_process";
import { join, resolve } from "path";
import { tmpdir } from "os";
import { Injectable, OnModuleDestroy } from "@nestjs/common";
import { Browser, BrowserContext, BrowserContextOptions, chromium } from "playwright";
import { promisify } from "util";

const execFileAsync = promisify(execFile);

interface BrowserArtifactOptions {
  harPath?: string;
  tracePath?: string;
}

interface BrowserLaunchOptions {
  headless?: boolean;
  viewport?: {
    width: number;
    height: number;
  };
  slowMo?: number;
}

interface BrowserExtensionLaunchOptions extends BrowserLaunchOptions {
  userDataDir: string;
  extensionPath: string;
}

@Injectable()
export class PlaywrightBrowserService implements OnModuleDestroy {
  private readonly browserPromises = new Map<string, Promise<Browser>>();
  private completedJobsSinceRecycle = 0;

  async createContext(
    storageState?: Record<string, unknown>,
    artifacts?: BrowserArtifactOptions,
    launchOptions?: BrowserLaunchOptions
  ) {
    if (launchOptions?.headless === false) {
      return this.createPersistentHeadfulContext(storageState, artifacts, launchOptions);
    }

    const browser = await this.getBrowser(launchOptions);
    const options: BrowserContextOptions = {
      ignoreHTTPSErrors: true,
      viewport: headlessViewport(launchOptions)
    };

    if (storageState) {
      options.storageState = storageState as BrowserContextOptions["storageState"];
    }

    if (artifacts?.harPath) {
      options.recordHar = {
        path: artifacts.harPath,
        content: "embed",
        mode: "full"
      };
    }

    const context = await browser.newContext({
      ...options
    });

    if (artifacts?.tracePath) {
      await context.tracing.start({
        screenshots: true,
        snapshots: true,
        sources: true
      });
    }

    return context;
  }

  async newPage(
    storageState?: Record<string, unknown>,
    artifacts?: BrowserArtifactOptions,
    launchOptions?: BrowserLaunchOptions
  ) {
    const context = await this.createContext(storageState, artifacts, launchOptions);
    const page = context.pages()[0] ?? await context.newPage();
    await page.bringToFront();
    return {
      context,
      page,
      finalizeArtifacts: async () => {
        if (artifacts?.tracePath) {
          try {
            await context.tracing.stop({
              path: artifacts.tracePath
            });
          } catch (error) {
            if (!(error instanceof Error) || !/enoent/i.test(error.message)) {
              throw error;
            }
          }
        }
      }
    };
  }

  async newExtensionPage(
    storageState: Record<string, unknown> | undefined,
    artifacts: BrowserArtifactOptions | undefined,
    launchOptions: BrowserExtensionLaunchOptions
  ) {
    const context = await this.createPersistentExtensionContext(storageState, artifacts, launchOptions);
    const page = context.pages()[0] ?? await context.newPage();
    await page.bringToFront().catch(() => undefined);
    return {
      context,
      page,
      finalizeArtifacts: async () => {
        if (artifacts?.tracePath) {
          try {
            await context.tracing.stop({
              path: artifacts.tracePath
            });
          } catch (error) {
            if (!(error instanceof Error) || !/enoent/i.test(error.message)) {
              throw error;
            }
          }
        }
      }
    };
  }

  private async getBrowser(launchOptions?: BrowserLaunchOptions) {
    const headless = launchOptions?.headless ?? true;
    const cacheKey = headless ? "headless" : "headful";

    if (!this.browserPromises.has(cacheKey)) {
      this.browserPromises.set(
        cacheKey,
        chromium.launch({
          headless,
          executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
          ignoreDefaultArgs: headless ? undefined : ["--no-startup-window"],
          slowMo: launchOptions?.slowMo,
          args: headless
            ? []
            : [
                "--window-position=0,0",
                `--window-size=${launchOptions?.viewport?.width ?? 1440},${launchOptions?.viewport?.height ?? 960}`,
                "--start-maximized",
                "--disable-features=CalculateNativeWinOcclusion",
                "--disable-gpu",
                "--disable-software-rasterizer",
                "--no-first-run",
                "--no-default-browser-check"
              ]
        })
      );
    }

    return this.browserPromises.get(cacheKey) as Promise<Browser>;
  }

  async onModuleDestroy() {
    await this.closeSharedBrowsers();
    this.browserPromises.clear();
  }

  async measureChromiumProcesses() {
    try {
      const { stdout } = await execFileAsync("ps", ["-eo", "pid=,rss=,comm=,args="], {
        timeout: 5000,
        maxBuffer: 1024 * 1024
      });
      const processes = stdout
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => /chrom(e|ium)|chrome-headless|playwright/i.test(line))
        .map((line) => {
          const match = /^(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
          if (!match) {
            return null;
          }

          return {
            pid: Number(match[1]),
            rssKb: Number(match[2]),
            command: match[3],
            args: match[4]
          };
        })
        .filter((process): process is { pid: number; rssKb: number; command: string; args: string } => Boolean(process));
      const totalRssKb = processes.reduce((sum, process) => sum + process.rssKb, 0);

      return {
        count: processes.length,
        totalRssKb,
        totalRssMiB: Math.round(totalRssKb / 1024),
        processes: processes.map((process) => ({
          pid: process.pid,
          rssKb: process.rssKb,
          command: process.command
        }))
      };
    } catch (error) {
      return {
        count: -1,
        totalRssKb: -1,
        totalRssMiB: -1,
        processes: [],
        error: error instanceof Error ? error.message : String(error)
      };
    }
  }

  async recycleSharedBrowserIfNeeded(reason: string) {
    this.completedJobsSinceRecycle += 1;
    const snapshot = await this.measureChromiumProcesses();
    const maxJobs = readPositiveInteger(process.env.PLAYWRIGHT_BROWSER_MAX_JOBS, 1);
    const maxRssMiB = readPositiveInteger(process.env.PLAYWRIGHT_BROWSER_MAX_RSS_MIB, 768);
    const shouldRecycle =
      this.completedJobsSinceRecycle >= maxJobs ||
      (snapshot.totalRssMiB >= 0 && snapshot.totalRssMiB >= maxRssMiB);

    if (!shouldRecycle) {
      return {
        recycled: false,
        reason,
        maxJobs,
        maxRssMiB,
        jobsSinceRecycle: this.completedJobsSinceRecycle,
        snapshot
      };
    }

    await this.closeSharedBrowsers();
    this.browserPromises.clear();
    this.completedJobsSinceRecycle = 0;

    return {
      recycled: true,
      reason,
      maxJobs,
      maxRssMiB,
      jobsSinceRecycle: maxJobs,
      snapshot
    };
  }

  private async closeSharedBrowsers() {
    for (const browserPromise of this.browserPromises.values()) {
      const browser = await browserPromise;
      await browser.close().catch(() => undefined);
    }
  }

  private async createPersistentHeadfulContext(
    storageState?: Record<string, unknown>,
    artifacts?: BrowserArtifactOptions,
    launchOptions?: BrowserLaunchOptions
  ) {
    const userDataDir = await mkdtemp(join(tmpdir(), "playwright-goiania-headful-"));
    const contextOptions: Parameters<typeof chromium.launchPersistentContext>[1] = {
      headless: false,
      ignoreHTTPSErrors: true,
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
      ignoreDefaultArgs: ["--no-startup-window"],
      slowMo: launchOptions?.slowMo,
      viewport: null,
      args: [
        "--window-position=0,0",
        `--window-size=${launchOptions?.viewport?.width ?? 1440},${launchOptions?.viewport?.height ?? 960}`,
        "--start-maximized",
        "--disable-features=CalculateNativeWinOcclusion",
        "--disable-gpu",
        "--disable-software-rasterizer",
        "--no-first-run",
        "--no-default-browser-check"
      ]
    };

    if (artifacts?.harPath) {
      contextOptions.recordHar = {
        path: artifacts.harPath,
        content: "embed",
        mode: "full"
      };
    }

    const context = await chromium.launchPersistentContext(userDataDir, contextOptions);
    await this.hydratePersistentContext(context, storageState);
    await this.startTracingIfNeeded(context, artifacts);
    const originalClose = context.close.bind(context);
    context.close = async () => {
      await originalClose();
      await rm(userDataDir, {
        recursive: true,
        force: true
      });
    };
    return context;
  }

  private async createPersistentExtensionContext(
    storageState: Record<string, unknown> | undefined,
    artifacts: BrowserArtifactOptions | undefined,
    launchOptions: BrowserExtensionLaunchOptions
  ) {
    const userDataDir = resolve(launchOptions.userDataDir);
    const extensionPath = resolve(launchOptions.extensionPath);
    await mkdir(userDataDir, {
      recursive: true
    });
    const contextOptions: Parameters<typeof chromium.launchPersistentContext>[1] = {
      headless: false,
      ignoreHTTPSErrors: true,
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
      ignoreDefaultArgs: ["--no-startup-window"],
      slowMo: launchOptions?.slowMo,
      viewport: null,
      args: [
        "--window-position=0,0",
        `--window-size=${launchOptions?.viewport?.width ?? 1440},${launchOptions?.viewport?.height ?? 960}`,
        "--start-maximized",
        "--disable-features=CalculateNativeWinOcclusion",
        "--disable-gpu",
        "--disable-software-rasterizer",
        "--no-first-run",
        "--no-default-browser-check",
        `--disable-extensions-except=${extensionPath}`,
        `--load-extension=${extensionPath}`
      ]
    };

    if (artifacts?.harPath) {
      contextOptions.recordHar = {
        path: artifacts.harPath,
        content: "embed",
        mode: "full"
      };
    }

    const context = await chromium.launchPersistentContext(userDataDir, contextOptions);
    await this.hydratePersistentContext(context, storageState);
    await this.startTracingIfNeeded(context, artifacts);
    return context;
  }

  private async startTracingIfNeeded(context: BrowserContext, artifacts?: BrowserArtifactOptions) {
    if (!artifacts?.tracePath) {
      return;
    }

    await context.tracing.start({
      screenshots: true,
      snapshots: true,
      sources: true
    });
  }

  private async hydratePersistentContext(
    context: BrowserContext,
    storageState?: Record<string, unknown>
  ) {
    const state = storageState as {
      cookies?: Array<Parameters<BrowserContext["addCookies"]>[0][number]>;
      origins?: Array<{
        origin: string;
        localStorage?: Array<{ name: string; value: string }>;
      }>;
    } | undefined;

    if (state?.cookies?.length) {
      await context.addCookies(state.cookies);
    }

    if (!state?.origins?.length) {
      return;
    }

    for (const originState of state.origins) {
      const page = await context.newPage();
      await page.goto(originState.origin, {
        waitUntil: "domcontentloaded"
      });
      await page.evaluate((entries) => {
        for (const entry of entries) {
          window.localStorage.setItem(entry.name, entry.value);
        }
      }, originState.localStorage ?? []);
      await page.close();
    }
  }
}

function readPositiveInteger(raw: string | undefined, fallback: number) {
  const value = Number(raw ?? "");
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

function headlessViewport(launchOptions?: BrowserLaunchOptions) {
  if (launchOptions?.headless === false) {
    return null;
  }

  return launchOptions?.viewport ?? {
    width: 1440,
    height: 960
  };
}
