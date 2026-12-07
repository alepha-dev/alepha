import { $inject, AbortedError, Alepha, TimeoutError } from "alepha";
import {
  $page,
  AlephaReactRouter,
  ReactDomServerProvider,
  ReactPageCacheProvider,
} from "alepha/react/router";
import {
  NodeHttpServerProvider,
  type NodeRequestEvent,
  ServerProvider,
} from "alepha/server";
import { describe, it } from "vitest";

import { reactServerOptions } from "../providers/ReactServerProvider.ts";

/**
 * SSR under the ambient signal (#E85): the visitor's render runs under the
 * request's signal, and the page cache's anonymous re-render, which serves
 * future visitors, never sees it.
 */
describe("SSR signal", () => {
  /**
   * Hands the test each request's disconnect controller, so it can play a
   * visitor leaving at an exact moment.
   */
  class TestServer extends NodeHttpServerProvider {
    public static controllers: AbortController[] = [];
    protected override createNodeRequestSignal(
      res: NodeRequestEvent["res"],
    ): AbortSignal {
      const signal = super.createNodeRequestSignal(res);
      const controller = new AbortController();
      signal.addEventListener("abort", () => controller.abort(signal.reason));
      TestServer.controllers.push(controller);
      return controller.signal;
    }
  }

  /**
   * Records the signal each render was given.
   */
  class TestDomServer extends ReactDomServerProvider {
    public static signals: Array<AbortSignal | undefined> = [];
    public override async load() {
      const module = await super.load();
      return {
        ...module,
        renderToReadableStream: (
          element: Parameters<typeof module.renderToReadableStream>[0],
          options?: Parameters<typeof module.renderToReadableStream>[1],
        ) => {
          TestDomServer.signals.push(options?.signal);
          return module.renderToReadableStream(element, options);
        },
      } as typeof module;
    }
  }

  const boot = async () => {
    TestServer.controllers = [];
    TestDomServer.signals = [];
    const loads: Array<{ signal: AbortSignal; anonymous: boolean }> = [];

    class App {
      alepha = $inject(Alepha);
      plain = $page({
        path: "/plain",
        loader: async () => {
          const anonymous = !!this.alepha.context.get(
            ReactPageCacheProvider.CHECK_KEY,
          );
          if (anonymous) {
            // The visitor leaves while the page is rendered again for the
            // cache: the re-render must not notice.
            for (const controller of TestServer.controllers) {
              controller.abort(new AbortedError("visitor gone"));
            }
            await new Promise((resolve) => setTimeout(resolve, 10));
          }
          loads.push({ signal: this.alepha.context.signal, anonymous });
          return { n: 1 };
        },
        component: () => "plain",
      });
    }

    const alepha = Alepha.create()
      .with({ provide: ServerProvider, use: TestServer })
      .with({ provide: ReactDomServerProvider, use: TestDomServer })
      .with(AlephaReactRouter)
      .with(App);
    await alepha.start();
    const base = alepha.inject(ServerProvider).hostname;
    return { alepha, base, loads };
  };

  it("renders the visitor's page under the request's signal", async ({
    expect,
  }) => {
    const { base, loads } = await boot();

    const res = await fetch(`${base}/plain`);
    await res.text();

    // The render's deadline narrows the request's signal (#Q4762): the
    // loader and React see a signal that follows it, not the same object.
    const visitor = loads.find((it) => !it.anonymous);
    expect(TestDomServer.signals[0]).toBe(visitor?.signal);
    TestServer.controllers[0].abort(new AbortedError("visitor gone"));
    expect(visitor?.signal.aborted).toBe(true);
    expect(visitor?.signal.reason).toBe(
      TestServer.controllers[0].signal.reason,
    );
  });

  it("aborts a render that passes its deadline while the visitor stays (#Q4762)", async ({
    expect,
  }) => {
    const seen: { reason?: unknown } = {};
    class Stuck {
      alepha = $inject(Alepha);
      stuck = $page({
        path: "/stuck",
        // A loader that never settles on its own: only its signal ends it.
        loader: async () => {
          const signal = this.alepha.context.signal;
          await new Promise((_, reject) => {
            signal.addEventListener("abort", () => {
              seen.reason = signal.reason;
              reject(signal.reason);
            });
          });
          return {};
        },
        component: () => "never",
      });
    }
    const alepha = Alepha.create().with(AlephaReactRouter).with(Stuck);
    alepha.store.set(reactServerOptions, {
      ...reactServerOptions.options.default,
      renderTimeout: 50,
    });
    await alepha.start();
    const base = alepha.inject(ServerProvider).hostname;

    const res = await fetch(`${base}/stuck`);
    // The whole body arrives: the visitor never left, the deadline ended it.
    await res.text();

    expect(seen.reason).toBeInstanceOf(TimeoutError);
  });

  it("re-renders for the cache under the app signal, and completes after the visitor left", async ({
    expect,
  }) => {
    const { alepha, base, loads } = await boot();

    const res = await fetch(`${base}/plain`);
    await res.text();
    await new Promise((resolve) => setTimeout(resolve, 50));

    const anonymous = loads.find((it) => it.anonymous);
    const visitor = loads.find((it) => !it.anonymous);
    expect(anonymous?.signal).not.toBe(visitor?.signal);
    expect(anonymous?.signal.aborted).toBe(false);
    expect(alepha.context.appSignal.aborted).toBe(false);
    expect(TestServer.controllers[0].signal.aborted).toBe(true);

    // The re-render finished, so the page went into the cache.
    const second = await fetch(`${base}/plain`);
    await second.text();
    expect(second.headers.get("x-alepha-cache")).toBe("hit; verdict=shared");
  });
});
