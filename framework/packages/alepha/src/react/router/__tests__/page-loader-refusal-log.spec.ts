import { AbortedError, Alepha, AlephaError } from "alepha";
import {
  LogDestinationProvider,
  MemoryDestinationProvider,
} from "alepha/logger";
import { ForbiddenError } from "alepha/server";
import { describe, expect, it } from "vitest";

import { AlephaReactRouter } from "../index.ts";
import { $page } from "../primitives/$page.ts";
import {
  ReactPageProvider,
  type ReactRouterState,
} from "../providers/ReactPageProvider.ts";
import { ReactServerTemplateProvider } from "../providers/ReactServerTemplateProvider.ts";

// `onError` returning null means "render the default error view": returning
// undefined rethrows, which is a router concern this spec is not about.
const stateFor = (path: string): ReactRouterState =>
  ({
    layers: [],
    url: new URL(`http://localhost${path}`),
    onError: () => null,
  }) as unknown as ReactRouterState;

class Router {
  refused = $page({
    path: "/refused",
    name: "refused",
    loader: () => {
      throw new ForbiddenError("Accès refusé");
    },
    lazy: async () => ({ default: () => null }),
  });

  broken = $page({
    path: "/broken",
    name: "broken",
    loader: () => {
      throw new AlephaError("boom");
    },
    lazy: async () => ({ default: () => null }),
  });

  ambientAbort = $page({
    path: "/ambient-abort",
    name: "ambientAbort",
    loader: () => {
      throw new DOMException("The connection was closed.", "AbortError");
    },
    lazy: async () => ({ default: () => null }),
  });

  ownAbort = $page({
    path: "/own-abort",
    name: "ownAbort",
    loader: () => {
      const own = new AbortController();
      own.abort(new AbortedError("internal fetch cancelled"));
      own.signal.throwIfAborted();
      return {};
    },
    lazy: async () => ({ default: () => null }),
  });
}

/**
 * A loader that refuses is the app working. An admin deep link a visitor may
 * not open throws a 403 and renders its refusal view; logging that at error
 * level fills the log with expected outcomes and buries the 5xx underneath.
 */
describe("$page loader logs a refusal below error level", () => {
  const boot = async () => {
    // At debug, so the line under test is kept, and into memory, where the
    // assertions read it: a LOG_LEVEL alone would send it to the console.
    const alepha = Alepha.create({ env: { LOG_LEVEL: "debug" } })
      .with({ provide: LogDestinationProvider, use: MemoryDestinationProvider })
      .with(AlephaReactRouter)
      .with(Router);
    const destination = alepha.inject(MemoryDestinationProvider);
    await alepha.start();
    const pages = alepha.inject(ReactPageProvider);
    const templates = alepha.inject(ReactServerTemplateProvider);
    // The loader failure as logged, at whichever level it was.
    const failures = (level: "ERROR" | "DEBUG") =>
      destination.logs.filter(
        (entry) =>
          entry.level === level && entry.message === "Page loader has failed",
      );
    const ssrErrors = (level: "ERROR" | "DEBUG") =>
      destination.logs.filter(
        (entry) =>
          entry.level === level && entry.message === "SSR rendering error",
      );
    return { alepha, pages, templates, destination, failures, ssrErrors };
  };

  it("logs a 4xx loader throw at debug", async () => {
    const { pages, failures } = await boot();

    const state = stateFor("/refused");
    await pages.createLayers(pages.page("refused"), state);

    expect(failures("ERROR")).toEqual([]);
    expect(failures("DEBUG")).toHaveLength(1);
    expect(failures("DEBUG")[0].data).toBeInstanceOf(ForbiddenError);
    // The page still renders its refusal: the error reaches the layer.
    expect(state.layers.at(-1)?.error).toBeInstanceOf(ForbiddenError);
  });

  it("still logs an error with no status at error level", async () => {
    const { pages, failures } = await boot();

    await pages.createLayers(pages.page("broken"), stateFor("/broken"));

    expect(failures("DEBUG")).toEqual([]);
    expect(failures("ERROR")).toHaveLength(1);
    expect(failures("ERROR")[0].data).toBeInstanceOf(AlephaError);
  });

  it("rethrows an ambient request-signal abort on the server without logging an ERROR (#Q5400)", async () => {
    const { alepha, pages, destination, failures } = await boot();
    const requestAbort = new AbortController();
    requestAbort.abort(
      new DOMException("The connection was closed.", "AbortError"),
    );

    const state = stateFor("/ambient-abort");
    await alepha.context.run(
      async () => {
        await expect(
          pages.createLayers(pages.page("ambientAbort"), state),
        ).rejects.toThrow("The connection was closed.");
      },
      { signal: requestAbort.signal },
    );

    expect(failures("ERROR")).toEqual([]);
    expect(destination.logs.filter((entry) => entry.level === "ERROR")).toEqual(
      [],
    );
    expect(state.layers).toEqual([]);
  });

  it("still logs an AbortError from the loader's own controller when the request signal is not aborted (#Q5400)", async () => {
    const { alepha, pages, failures } = await boot();
    const requestAbort = new AbortController();

    const state = stateFor("/own-abort");
    await alepha.context.run(
      async () => {
        await pages.createLayers(pages.page("ownAbort"), state);
      },
      { signal: requestAbort.signal },
    );

    expect(failures("DEBUG")).toEqual([]);
    expect(failures("ERROR")).toHaveLength(1);
    expect(failures("ERROR")[0].data).toBeInstanceOf(AbortedError);
    expect(state.layers.at(-1)?.error).toBeInstanceOf(AbortedError);
  });

  it("does not log SSR rendering error at ERROR level on an ambient request-signal abort (#Q5400)", async () => {
    const { alepha, templates, ssrErrors } = await boot();
    const requestAbort = new AbortController();
    const disconnect = new DOMException(
      "The connection was closed.",
      "AbortError",
    );
    requestAbort.abort(disconnect);

    await alepha.context.run(
      async () => {
        await templates.renderErrorDocument(disconnect);
      },
      { signal: requestAbort.signal },
    );

    expect(ssrErrors("ERROR")).toEqual([]);
    expect(ssrErrors("DEBUG")).toHaveLength(1);

    // An unrelated AbortError while the request signal is alive still logs at ERROR.
    const aliveRequest = new AbortController();
    await alepha.context.run(
      async () => {
        await templates.renderErrorDocument(
          new AbortedError("internal render abort"),
        );
      },
      { signal: aliveRequest.signal },
    );

    expect(ssrErrors("ERROR")).toHaveLength(1);
  });

  it("terminates createEarlyHtmlStream and createHtmlStream without hanging or ERROR logs on an ambient request-signal abort (#Q5400)", async () => {
    const { alepha, templates, destination } = await boot();
    const requestAbort = new AbortController();
    const disconnect = new DOMException(
      "The connection was closed.",
      "AbortError",
    );
    requestAbort.abort(disconnect);

    const drain = async (stream: ReadableStream<Uint8Array>) => {
      const reader = stream.getReader();
      try {
        while (true) {
          const { done } = await reader.read();
          if (done) break;
        }
      } finally {
        reader.releaseLock();
      }
    };

    await alepha.context.run(
      async () => {
        const earlyStream = templates.createEarlyHtmlStream({}, async () => {
          throw disconnect;
        });
        await expect(drain(earlyStream)).rejects.toThrow(
          "The connection was closed.",
        );

        const failingReactStream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.error(disconnect);
          },
        });
        const htmlStream = templates.createHtmlStream(
          failingReactStream,
          stateFor("/ambient-abort"),
        );
        await drain(htmlStream);
      },
      { signal: requestAbort.signal },
    );

    expect(destination.logs.filter((entry) => entry.level === "ERROR")).toEqual(
      [],
    );
  });
});
