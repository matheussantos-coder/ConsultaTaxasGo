import { mkdir, mkdtemp, rm } from "fs/promises";
import { join, resolve } from "path";
import { tmpdir } from "os";
import { Injectable, OnModuleDestroy } from "@nestjs/common";
import { Browser, BrowserContext, BrowserContextOptions, chromium } from "playwright";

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
    for (const browserPromise of this.browserPromises.values()) {
      const browser = await browserPromise;
      await browser.close();
    }
    this.browserPromises.clear();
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

function headlessViewport(launchOptions?: BrowserLaunchOptions) {
  if (launchOptions?.headless === false) {
    return null;
  }

  return launchOptions?.viewport ?? {
    width: 1440,
    height: 960
  };
}
