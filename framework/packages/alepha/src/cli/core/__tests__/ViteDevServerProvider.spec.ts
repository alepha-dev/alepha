import { EventEmitter } from "node:events";

import { $hook, Alepha, AlephaError, type AlephaMeta } from "alepha";
import { FileSystemProvider, MemoryFileSystemProvider } from "alepha/system";
import { afterEach, beforeEach, describe, it, vi } from "vitest";

import {
  type DevServerOptions,
  ViteDevServerProvider,
} from "../providers/ViteDevServerProvider.ts";
import { MetaResolver } from "../services/MetaResolver.ts";
import { ViteUtils } from "../services/ViteUtils.ts";

/**
 * Replaces the two things the retry loop touches - the file watcher and the
 * loader - with something a test can drive, and holds the first load open so
 * the "a change arrived mid-restart" window can be inspected while it is open.
 */
class TestViteDevServerProvider extends ViteDevServerProvider {
  public readonly loadCalls: Array<Set<string>> = [];
  public readonly watcher = new EventEmitter();
  public readonly firstAttempt = Promise.withResolvers<void>();

  public testWaitForSuccessfulLoad = this.waitForSuccessfulLoad.bind(this);

  public holdModules(files: Record<string, Array<{ id: string | null }>>) {
    (this.server as any).moduleGraph = {
      getModulesByFile: (file: string) =>
        files[file] ? new Set(files[file]) : undefined,
    };
  }

  public useFakeServer(listen: () => Promise<void>): void {
    this.options = { root: "/" } as DevServerOptions;
    this.server = {
      watcher: this.watcher,
      config: { server: { port: 4321 } },
      listen,
    } as any;
  }

  protected override async loadAlepha(
    _isInitialLoad = false,
    filesToInvalidate?: Set<string>,
  ): Promise<Alepha> {
    const attempt = this.loadCalls.push(new Set(filesToInvalidate ?? []));
    if (attempt === 1) {
      // Hold the first attempt open for as long as the test wants.
      await this.firstAttempt.promise;
      throw new AlephaError("still broken");
    }
    return {} as Alepha;
  }

  protected override sendBrowserReload(): void {}
  protected override sendErrorOverlay(): void {}
  protected override logError(): void {}
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("ViteDevServerProvider: retry loop", () => {
  it("coalesces changes that arrive while a retry is in flight", async ({
    expect,
  }) => {
    const alepha = Alepha.create();
    const provider = alepha.inject(TestViteDevServerProvider);
    provider.useFakeServer(async () => {});

    const loaded = provider.testWaitForSuccessfulLoad();

    provider.watcher.emit("change", "/src/a.ts");
    await tick();

    // Two more files land while the first attempt is still running - a "save
    // all", a git checkout, a formatter sweep. Each used to start its own
    // concurrent load against the same module graph.
    provider.watcher.emit("change", "/src/b.ts");
    provider.watcher.emit("change", "/src/c.ts");
    await tick();

    expect(provider.loadCalls.length).toBe(1);

    provider.firstAttempt.resolve();
    await loaded;

    // One follow-up, carrying BOTH files saved while the first ran.
    expect(provider.loadCalls.length).toBe(2);
    expect([...provider.loadCalls[1]].sort()).toEqual([
      "/src/b.ts",
      "/src/c.ts",
    ]);
  });

  it("ignores a file of a dot-folder Tailwind scanned, which nothing imports", async ({
    expect,
  }) => {
    const alepha = Alepha.create().with({
      provide: FileSystemProvider,
      use: MemoryFileSystemProvider,
    });
    const provider = alepha.inject(TestViteDevServerProvider);
    provider.useFakeServer(async () => {});
    // What Vite keeps for a file only registered as a dependency: no `id`.
    provider.holdModules({
      "/.claude/notes.md": [{ id: null }],
      "/.gen/routes.ts": [{ id: "/.gen/routes.ts" }],
    });

    const loaded = provider.testWaitForSuccessfulLoad();
    provider.watcher.emit("change", "/.claude/notes.md");
    await tick();
    expect(provider.loadCalls.length).toBe(0);

    provider.watcher.emit("change", "/.gen/routes.ts");
    await tick();
    expect(provider.loadCalls.length).toBe(1);

    provider.watcher.emit("change", "/src/a.ts");
    provider.firstAttempt.resolve();
    await loaded;
  });

  it("a port already in use ends the dev server instead of waiting for an edit", async ({
    expect,
  }) => {
    const alepha = Alepha.create();
    const provider = alepha.inject(TestViteDevServerProvider);
    provider.useFakeServer(async () => {
      const error: NodeJS.ErrnoException = new Error(
        "listen EADDRINUSE: address already in use :::4321",
      );
      error.code = "EADDRINUSE";
      throw error;
    });

    // No edit can free a socket, so falling into the retry loop here left the
    // command sitting there looking alive while serving nothing.
    await expect(provider.start()).rejects.toThrow(
      "Port 4321 is already in use",
    );
  });
});

/**
 * A watcher on which a file is saved as soon as something listens for one:
 * the edit a developer makes after reading the error.
 */
class SavingWatcher extends EventEmitter {
  public override on(event: string, listener: (...args: any[]) => void): this {
    super.on(event, listener);
    if (event === "change") {
      queueMicrotask(() => this.emit("change", "/app/src/main.server.ts"));
    }
    return this;
  }
}

/**
 * Stands in for Vite's `loadEnv`: the `.env` of the app, as the test last
 * wrote it.
 */
class EnvFileViteUtils extends ViteUtils {
  public envFile: Record<string, string> = {};

  public override async importVite(): Promise<any> {
    return { loadEnv: () => ({ ...this.envFile }) };
  }
}

/**
 * The real loader and the real start, over a Vite server reduced to an entry
 * module the test writes: `entryModule` is what evaluating it does.
 */
class EntryViteDevServerProvider extends ViteDevServerProvider {
  public loads = 0;
  public entryModule: () => void = () => {};

  public testLoadAlepha = () => this.loadAlepha(true);

  public useFakeServer(): void {
    this.options = {
      root: "/app",
      entry: { root: "/app", server: "src/main.server.ts" },
    } as DevServerOptions;
    this.server = {
      watcher: new SavingWatcher(),
      config: { server: { port: 4321 } },
      moduleGraph: {
        invalidateAll: () => {},
        getModulesByFile: () => undefined,
      },
      ssrLoadModule: async () => {
        this.loads += 1;
        this.entryModule();
        return {};
      },
      listen: async () => {},
    } as any;
  }

  protected override sendBrowserReload(): void {}
  protected override sendErrorOverlay(): void {}
  protected override logError(): void {}
}

describe("ViteDevServerProvider: an app that fails to load or start", () => {
  const ENV_KEY = "ALEPHA_DEV_SPEC_VALUE";
  const realEnv = process.env;

  afterEach(() => {
    process.env = realEnv;
    delete process.env[ENV_KEY];
    (globalThis as any).__alepha = undefined;
  });

  const setup = () => {
    const alepha = Alepha.create()
      .with({ provide: FileSystemProvider, use: MemoryFileSystemProvider })
      .with({ provide: ViteUtils, use: EnvFileViteUtils });
    const provider = alepha.inject(EntryViteDevServerProvider);
    provider.useFakeServer();
    return { provider, vite: alepha.inject(EnvFileViteUtils) };
  };

  it("drops the .env values of a load that failed after the entry was evaluated", async ({
    expect,
  }) => {
    const { provider, vite } = setup();
    const seen: Array<string | undefined> = [];

    // An entry saved half-edited: it evaluates, and never reaches `run()`.
    vite.envFile = { [ENV_KEY]: "one" };
    provider.entryModule = () => {
      seen.push(process.env[ENV_KEY]);
    };
    await expect(provider.testLoadAlepha()).rejects.toThrow(
      /Alepha instance not found/,
    );

    expect(process.env[ENV_KEY]).toBeUndefined();

    // The entry is fixed and the `.env` edited: the next load reads the file
    // as it is now.
    vite.envFile = { [ENV_KEY]: "two" };
    provider.entryModule = () => {
      seen.push(process.env[ENV_KEY]);
      (globalThis as any).__alepha = Alepha.create();
    };
    await provider.testLoadAlepha();

    expect(seen).toEqual(["one", "two"]);
  });

  it("keeps waiting for an edit while the app still fails to start", async ({
    expect,
  }) => {
    const { provider } = setup();
    let failures = 2;
    let stopped = 0;

    class Database {
      protected readonly onStop = $hook({
        on: "stop",
        handler: () => {
          stopped += 1;
        },
      });

      protected readonly onStart = $hook({
        on: "start",
        handler: () => {
          if (failures > 0) {
            failures -= 1;
            throw new AlephaError("db down");
          }
        },
      });
    }

    provider.entryModule = () => {
      (globalThis as any).__alepha = Alepha.create().with(Database);
    };
    await provider.testLoadAlepha();

    // Every save reloads an app whose start hook still fails: the second
    // failure used to end `alepha dev`.
    await provider.start();

    expect(failures).toBe(0);
    // A failed `start()` unwinds itself: each instance whose start failed
    // ran its stop hooks, so the retry loop leaves none half-started.
    expect(stopped).toBe(2);
    expect(provider.loads).toBe(3);
    expect(provider.alepha?.isStarted()).toBe(true);
    await provider.alepha?.stop();
  });
});

/**
 * A loader whose partial reload fails the way a module graph that went stale
 * mid-load does, and whose full reload succeeds.
 */
class StaleGraphViteDevServerProvider extends ViteDevServerProvider {
  public readonly loads: Array<"partial" | "full"> = [];
  public overlays = 0;
  public brokenOnFullReload = false;

  public async testReload(files: string[]): Promise<void> {
    for (const file of files) this.changedFiles.add(file);
    await this.performReload();
  }

  public get loaded(): boolean {
    return this.alepha !== null && this.alepha !== undefined;
  }

  protected override async loadAlepha(
    _isInitialLoad = false,
    _filesToInvalidate?: Set<string>,
  ): Promise<Alepha> {
    const kind = this.hasError ? "full" : "partial";
    this.loads.push(kind);
    if (kind === "partial" || this.brokenOnFullReload) {
      this.hasError = true;
      throw new AlephaError("TOO_LATE_SUBSTITUTION");
    }
    this.hasError = false;
    this.alepha = { start: async () => {} } as unknown as Alepha;
    return this.alepha;
  }

  protected override sendBrowserReload(): void {}
  protected override sendErrorOverlay(): void {
    this.overlays += 1;
  }
  protected override logError(): void {}
}

describe("ViteDevServerProvider: a partial reload that fails", () => {
  it("retries once with the whole graph before reporting anything", async ({
    expect,
  }) => {
    // A save landing while a reload is loading lets Vite evaluate a module
    // file twice, so one `$module` exists as two classes and is registered
    // twice. Only a partial reload can see that; a full one never does.
    const provider = Alepha.create().inject(StaleGraphViteDevServerProvider);

    await provider.testReload(["/src/Home.tsx"]);

    expect(provider.loads).toEqual(["partial", "full"]);
    expect(provider.overlays).toBe(0);
    expect(provider.loaded).toBe(true);
  });

  it("still reports an error the full reload repeats", async ({ expect }) => {
    const provider = Alepha.create().inject(StaleGraphViteDevServerProvider);
    provider.brokenOnFullReload = true;

    await provider.testReload(["/src/Home.tsx"]);

    expect(provider.loads).toEqual(["partial", "full"]);
    expect(provider.overlays).toBe(1);
    expect(provider.loaded).toBe(false);
  });
});

/**
 * Stands in for Vite: records the config the dev server is created from and
 * stops there, since the config is all this spec reads.
 */
class RecordingViteUtils extends ViteUtils {
  public configs: Array<{ plugins?: Array<{ name?: string }> }> = [];

  public async importVite(): Promise<any> {
    return {
      createServer: async (config: any) => {
        this.configs.push(config);
        throw new AlephaError("stop: the config is all this spec reads");
      },
      createLogger: () => ({ error: () => {} }),
      resolveConfig: async () => ({ server: {} }),
    };
  }

  public async importViteReact(): Promise<any> {
    return undefined;
  }
}

/**
 * A build record without the git calls behind the real one.
 */
class FixedMetaResolver extends MetaResolver {
  public installed: AlephaMeta[] = [];

  public async resolve(): Promise<AlephaMeta> {
    return { name: "shop" } as AlephaMeta;
  }

  public install(meta: AlephaMeta): void {
    this.installed.push(meta);
  }
}

/**
 * A provider whose dev head can be read without a Vite server.
 */
class HeadViteDevServerProvider extends ViteDevServerProvider {
  public announced(options: Partial<DevServerOptions>): string {
    this.options = options as DevServerOptions;
    return this.announcedHost();
  }

  public async head(options: Partial<DevServerOptions>): Promise<string> {
    this.options = options as DevServerOptions;
    this.server = {
      transformIndexHtml: async (_url: string, html: string) => html,
    } as any;
    return this.generateDevHead();
  }
}

describe("ViteDevServerProvider: host, constants and CORS", () => {
  // The variable of whoever runs the suite is no part of these specs.
  beforeEach(() => {
    vi.stubEnv("SERVER_HOST", "");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const configFor = async (options: Partial<DevServerOptions>) => {
    const alepha = Alepha.create()
      .with({ provide: ViteUtils, use: RecordingViteUtils })
      .with({ provide: MetaResolver, use: FixedMetaResolver });
    await alepha
      .inject(ViteDevServerProvider)
      .init({
        root: "/app",
        entry: { root: "/app", server: "src/main.server.ts" },
        port: 4321,
        ...options,
      } as DevServerOptions)
      .catch(() => undefined);
    return alepha.inject(RecordingViteUtils).configs[0] as any;
  };

  it("binds the host it is given, and only then", async ({ expect }) => {
    expect((await configFor({ host: "0.0.0.0" })).server.host).toBe("0.0.0.0");
    expect((await configFor({})).server.host).toBeUndefined();
  });

  it("binds SERVER_HOST when the caller names no host", async ({ expect }) => {
    vi.stubEnv("SERVER_HOST", "127.0.0.1");

    expect((await configFor({})).server.host).toBe("127.0.0.1");
    expect((await configFor({ host: "0.0.0.0" })).server.host).toBe("0.0.0.0");
  });

  it("announces an address that can be opened", ({ expect }) => {
    const announced = (options: Partial<DevServerOptions>) =>
      Alepha.create().inject(HeadViteDevServerProvider).announced(options);

    expect(announced({})).toBe("localhost");
    vi.stubEnv("SERVER_HOST", "127.0.0.1");
    expect(announced({})).toBe("127.0.0.1");
    vi.stubEnv("SERVER_HOST", "0.0.0.0");
    expect(announced({})).toBe("localhost");
    vi.stubEnv("SERVER_HOST", "::1");
    expect(announced({})).toBe("[::1]");
    expect(announced({ host: "0.0.0.0", displayHost: "192.168.1.48" })).toBe(
      "192.168.1.48",
    );
  });

  it("leaves CORS to the app", async ({ expect }) => {
    // Vite's middleware answered preflights before the app's own policy.
    expect((await configFor({})).server.cors).toBe(false);
  });

  it("adds the caller's constants to the server's define", async ({
    expect,
  }) => {
    const config = await configFor({
      define: { __APP_CONFIG__: '{"mode":"dev"}' },
    });

    expect(config.define.__APP_CONFIG__).toBe('{"mode":"dev"}');
  });

  it("installs the build record in this process, for an alepha Vite SSR externalizes", async ({
    expect,
  }) => {
    const alepha = Alepha.create()
      .with({ provide: ViteUtils, use: RecordingViteUtils })
      .with({ provide: MetaResolver, use: FixedMetaResolver });
    await alepha
      .inject(ViteDevServerProvider)
      .init({
        root: "/app",
        entry: { root: "/app", server: "src/main.server.ts" },
        port: 4321,
      } as DevServerOptions)
      .catch(() => undefined);

    // `define` never reaches `alepha` loaded from node_modules downstream.
    expect(alepha.inject(FixedMetaResolver).installed).toEqual([
      { name: "shop" },
    ]);
  });

  it("hands the caller's constants to the browser as globals, and nothing without them", async ({
    expect,
  }) => {
    const alepha = Alepha.create();
    const provider = alepha.inject(HeadViteDevServerProvider);
    const entry = { root: "/app", server: "src/main.server.ts" };

    const withConstants = await provider.head({
      entry,
      define: { __APP_CONFIG__: '{"apiUrl":"https://api.test"}' },
    });
    const plain = await provider.head({ entry });

    expect(withConstants).toContain(
      'globalThis["__APP_CONFIG__"]={"apiUrl":"https://api.test"};',
    );
    expect(plain).not.toContain("__APP_CONFIG__");
  });
});

describe("ViteDevServerProvider: the Vite server it creates", () => {
  it("renders the app's .client modules on the server as the build does: not at all", async ({
    expect,
  }) => {
    // Without this, a server render of a `.client` module would show its
    // real content under `alepha dev` and nothing in production.
    const alepha = Alepha.create()
      .with({ provide: ViteUtils, use: RecordingViteUtils })
      .with({ provide: MetaResolver, use: FixedMetaResolver });
    const provider = alepha.inject(ViteDevServerProvider);
    const vite = alepha.inject(RecordingViteUtils);

    await expect(
      provider.init({
        root: "/app",
        entry: { root: "/app", server: "src/main.server.ts" },
        port: 4321,
      } as DevServerOptions),
    ).rejects.toThrow(/stop/);

    const names = (vite.configs[0]?.plugins ?? []).map(
      (plugin) => plugin?.name,
    );
    expect(names).toContain("alepha-client-modules");
  });
});

/**
 * Records the reloads `handleHotUpdate` queues, without running one.
 */
class HotUpdateViteDevServerProvider extends ViteDevServerProvider {
  public scheduled = 0;

  public get queued(): string[] {
    return [...this.changedFiles];
  }

  public dotDirectory(path: string): boolean {
    return this.isInDotDirectory(path);
  }

  protected override scheduleReload(): void {
    this.scheduled++;
  }
}

describe("ViteDevServerProvider: what a changed file reloads", () => {
  const setup = async (root = "/app") => {
    const alepha = Alepha.create()
      .with({ provide: FileSystemProvider, use: MemoryFileSystemProvider })
      .with({ provide: ViteUtils, use: RecordingViteUtils })
      .with({ provide: MetaResolver, use: FixedMetaResolver });
    const fs = alepha.inject(MemoryFileSystemProvider);
    const provider = alepha.inject(HotUpdateViteDevServerProvider);
    await provider
      .init({
        root,
        entry: { root, server: "src/main.server.ts" },
        port: 4321,
      } as DevServerOptions)
      .catch(() => undefined);
    const config = alepha.inject(RecordingViteUtils).configs[0] as any;
    const plugin = config.plugins.find((p: any) => p?.name === "alepha");
    // As Vite hands a change to the plugin: `modules` is empty for a file
    // no module imports, and holds one with no `id` for a file Tailwind only
    // scans.
    const change = (file: string, modules: unknown[] = []) =>
      plugin.handleHotUpdate({ file, modules });
    return { fs, provider, config, change };
  };

  it("queues no reload for a file under a dot-folder of the app", async ({
    expect,
  }) => {
    // A browser driver appending to `.playwright-cli/console-*.log` each
    // time the page logged restarted the app in a loop.
    const { provider, change } = await setup();

    await change("/app/.playwright-cli/console-2026-11-29.log");
    await change("/app/.claude/settings.local.json");
    await change("/app/.vscode/settings.json");
    await change("/app/.idea/workspace.xml");
    await change("/app/src/.cache/state.json");

    expect(provider.queued).toEqual([]);
    expect(provider.scheduled).toBe(0);
  });

  it("queues no reload for what a native build writes in a Capacitor app", async ({
    expect,
  }) => {
    const { fs, provider, change } = await setup();
    await fs.writeFile("/app/capacitor.config.ts", "");

    await change("/app/ios/DerivedData/Build/Intermediates.noindex/x.o");
    await change("/app/ios/App/build/Logs/x.xcactivitylog");
    await change("/app/android/app/build/intermediates/x.bin");
    await change("/app/dist-capacitor/public/index.html");
    expect(provider.queued).toEqual([]);

    // Imported, or not at the root: the app's own.
    await change("/app/ios/version.json", [{ id: "x", _ssrModule: {} }]);
    await change("/app/docs/ios/intro.md");
    expect(provider.queued).toEqual([
      "/app/ios/version.json",
      "/app/docs/ios/intro.md",
    ]);
  });

  it("reloads for ios/ and android/ in an app that is no Capacitor app", async ({
    expect,
  }) => {
    const { provider, change } = await setup();

    await change("/app/ios/guide.md");

    expect(provider.queued).toEqual(["/app/ios/guide.md"]);
  });

  it("still reloads for a module the app imports from a dot-folder", async ({
    expect,
  }) => {
    // Generated code under `.gen/`, imported by the app.
    const { provider, config, change } = await setup();

    await change("/app/.gen/index.ts", [{ id: "x", _ssrModule: {} }]);

    expect(provider.queued).toEqual(["/app/.gen/index.ts"]);
    expect(provider.scheduled).toBe(1);
    // The watcher still sees dot-folders: ignoring them there would hide
    // those imports from Vite too.
    expect(config.server.watch).toBeUndefined();
  });

  it("leaves .env files to Vite's restart", async ({ expect }) => {
    const { provider } = await setup();

    expect(provider.dotDirectory("/app/.env")).toBe(false);
    expect(provider.dotDirectory("/app/.env.local")).toBe(false);
    expect(provider.dotDirectory("/app/..data/x.log")).toBe(true);
    expect(provider.dotDirectory("/elsewhere/.config/x.ts")).toBe(false);
  });

  it("does not skip an app that itself sits under a dot-folder", async ({
    expect,
  }) => {
    const root = "/repo/.worktrees/q1/app";
    const { provider, change } = await setup(root);

    await change(`${root}/.claude/x.json`);
    await change(`${root}/docs/guide.md`);

    expect(provider.queued).toEqual([`${root}/docs/guide.md`]);
  });

  it("still reloads for a file the app reads at runtime", async ({
    expect,
  }) => {
    // Markdown the docs app reads with `fs` is in no module graph, and an
    // edit to it is meant to show.
    const { provider, change } = await setup();

    await change("/app/docs/1-guides/intro.md");

    expect(provider.queued).toEqual(["/app/docs/1-guides/intro.md"]);
    expect(provider.scheduled).toBe(1);
  });

  it("reloads for a server file the stylesheet scans too", async ({
    expect,
  }) => {
    // Tailwind's module for it is the client's, and comes first.
    const { provider, change } = await setup();

    await change("/app/src/api/Hello.ts", [
      { id: "x", _clientModule: {} },
      { id: "x", _ssrModule: {} },
    ]);

    expect(provider.queued).toEqual(["/app/src/api/Hello.ts"]);
    expect(provider.scheduled).toBe(1);
  });

  it("still reloads for such a file once the stylesheet scans it", async ({
    expect,
  }) => {
    // The browser loaded the CSS: Tailwind registered every file it scans.
    const { provider, change } = await setup();

    await change("/app/src/content/post.md", [{ id: null, _clientModule: {} }]);
    await change("/app/.claude/notes.md", [{ id: null, _clientModule: {} }]);

    expect(provider.queued).toEqual(["/app/src/content/post.md"]);
    expect(provider.scheduled).toBe(1);
  });

  it("leaves a stylesheet another one imports to Vite's HMR", async ({
    expect,
  }) => {
    // Tailwind inlines the `@import`, so Vite knows the file by its path only.
    const { provider, change } = await setup();
    const scanned = [{ id: null, _clientModule: {} }];

    expect(await change("/app/src/theme.css", scanned)).toBeUndefined();
    expect(await change("/app/.gen/theme.css", scanned)).toBeUndefined();

    expect(provider.queued).toEqual([]);
    expect(provider.scheduled).toBe(0);
  });

  it("leaves a file only the browser imports to Vite's HMR", async ({
    expect,
  }) => {
    const { provider, change } = await setup();

    const handled = await change("/app/src/main.browser.ts", [
      { id: "x", _clientModule: {} },
      { id: "x", _clientModule: {} },
    ]);

    // Not `[]`, which would take the update away from Vite.
    expect(handled).toBeUndefined();
    expect(provider.queued).toEqual([]);
    expect(provider.scheduled).toBe(0);
  });
});
