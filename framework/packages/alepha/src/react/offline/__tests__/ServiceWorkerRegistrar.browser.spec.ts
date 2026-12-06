import { Alepha } from "alepha";
import { describe, it } from "vitest";

import {
  $serviceWorker,
  AlephaReactOffline,
  OfflineWorker,
  offlineOptions,
  ServiceWorkerRegistrar,
} from "../index.browser.ts";

/**
 * A browser with a service worker container, in a secure context, on code a
 * build made: every condition the registrar reads, each one switchable.
 */
class TestRegistrar extends ServiceWorkerRegistrar {
  public built: string | undefined = "2026-12-06-abc1234";
  public secure = true;
  public entries: string[] = [];
  public registered: Array<{ url: string; options: unknown }> = [];
  public posted: unknown[] = [];
  public failure?: Error;
  public hasContainer = true;

  protected override buildId() {
    return this.built;
  }

  protected override isSecureContext() {
    return this.secure;
  }

  protected override resourceEntries() {
    return this.entries;
  }

  protected override container() {
    if (!this.hasContainer) {
      return undefined;
    }
    return {
      register: async (url: string, options: unknown) => {
        if (this.failure) {
          throw this.failure;
        }
        this.registered.push({ url: String(url), options });
      },
      ready: Promise.resolve({
        active: {
          postMessage: (message: unknown) => this.posted.push(message),
        },
      }),
    } as unknown as ServiceWorkerContainer;
  }
}

describe("ServiceWorkerRegistrar", () => {
  class App {
    offline = $serviceWorker();
  }

  const setup = () => {
    const alepha = Alepha.create()
      .with({ provide: ServiceWorkerRegistrar, use: TestRegistrar })
      .with(AlephaReactOffline)
      .with(App);
    return { alepha, registrar: alepha.inject(TestRegistrar) };
  };

  it("registers the script and its scope under the base, never from the HTTP cache", async ({
    expect,
  }) => {
    const { registrar } = setup();

    await registrar.register();

    expect(registrar.registered).toEqual([
      { url: "/sw.js", options: { scope: "/", updateViaCache: "none" } },
    ]);
  });

  it("registers once the page has loaded, from the ready hook", async ({
    expect,
  }) => {
    const { alepha, registrar } = setup();

    // jsdom's document is complete already: the load has happened.
    await alepha.start();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(registrar.registered).toHaveLength(1);
  });

  it("passes the script URL through the Trusted Types policy", async ({
    expect,
  }) => {
    const created: string[] = [];
    const g = globalThis as Record<PropertyKey, unknown>;
    g.trustedTypes = {
      createPolicy: () => ({
        createHTML: (input: string) => input,
        createScript: (input: string) => input,
        createScriptURL: (input: string) => {
          created.push(input);
          return input;
        },
      }),
    };
    try {
      const { registrar } = setup();

      await registrar.register();

      expect(created).toEqual(["/sw.js"]);
    } finally {
      delete g.trustedTypes;
      delete g[Symbol.for("alepha.trustedTypes.policy")];
    }
  });

  it("posts the same-origin hashed files the page loaded", async ({
    expect,
  }) => {
    const { registrar } = setup();
    const origin = window.location.origin;
    registrar.entries = [
      `${origin}/entry.abc.js`,
      `${origin}/chunk.lazy.js`,
      `${origin}/chunk.lazy.js`,
      `${origin}/logo.png`,
      `${origin}/api/users`,
      "https://cdn.test/chunk.other.js",
    ];

    await registrar.register();

    expect(registrar.posted).toEqual([
      {
        type: OfflineWorker.MESSAGE_LOADED,
        urls: ["/entry.abc.js", "/chunk.lazy.js"],
      },
    ]);
  });

  it("logs a failure and never throws", async ({ expect }) => {
    const { registrar } = setup();
    registrar.failure = new TypeError("SecurityError");

    await expect(registrar.register()).resolves.toBeUndefined();
    expect(registrar.posted).toEqual([]);
  });

  it("reads its build from the app's meta in a browser bundle", ({
    expect,
  }) => {
    const alepha = Alepha.create().with(AlephaReactOffline).with(App);

    // A test run is no build: nothing registers, and nothing throws.
    expect(alepha.inject(ServiceWorkerRegistrar).shouldRegister()).toBe(false);
  });

  describe("registers nothing", () => {
    it("under alepha dev, where no build made the code", ({ expect }) => {
      const { registrar } = setup();
      registrar.built = undefined;

      expect(registrar.shouldRegister()).toBe(false);
    });

    it("outside a secure context", ({ expect }) => {
      const { registrar } = setup();
      registrar.secure = false;

      expect(registrar.shouldRegister()).toBe(false);
    });

    it("in a browser without service workers", ({ expect }) => {
      const { registrar } = setup();
      registrar.hasContainer = false;

      expect(registrar.shouldRegister()).toBe(false);
    });

    it("when turned off (a native shell, a desktop window)", ({ expect }) => {
      const { alepha, registrar } = setup();
      alepha.store.set(offlineOptions, { enabled: false });

      expect(registrar.shouldRegister()).toBe(false);
    });

    it("with no $serviceWorker in the app", ({ expect }) => {
      const alepha = Alepha.create()
        .with({ provide: ServiceWorkerRegistrar, use: TestRegistrar })
        .with(AlephaReactOffline);

      expect(alepha.inject(TestRegistrar).shouldRegister()).toBe(false);
    });

    it("but registers when everything holds", ({ expect }) => {
      const { registrar } = setup();

      expect(registrar.shouldRegister()).toBe(true);
    });
  });
});
