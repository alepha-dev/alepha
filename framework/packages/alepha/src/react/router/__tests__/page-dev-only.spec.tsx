import { Alepha } from "alepha";
import { ServerProvider } from "alepha/server";
import { describe, it } from "vitest";

import { AlephaReactRouter, ReactPageProvider } from "../index.ts";
import { $page } from "../primitives/$page.ts";

/**
 * A `devOnly` page is served under `alepha dev` and in tests, and dropped,
 * with everything nested under it, in production.
 */
class App {
  home = $page({ path: "/", component: () => "home" });

  styleGuide = $page({
    path: "/style-guide",
    devOnly: true,
    component: () => "style guide",
  });

  // A section marked once at its root: both children go with it, one linked
  // by `parent`, one by `children`.
  lab = $page({
    path: "/lab",
    devOnly: true,
    children: () => [this.buttons],
  });

  buttons = $page({ path: "/buttons", component: () => "buttons" });

  inputs = $page({
    path: "/inputs",
    parent: this.lab,
    component: () => "inputs",
  });
}

const start = async (env: Record<string, any> = {}) => {
  const alepha = Alepha.create({
    env: { SERVER_PORT: 0, APP_SECRET: "test-secret", ...env },
  }).with(AlephaReactRouter);
  alepha.inject(App);
  await alepha.start();
  const hostname = alepha.inject(ServerProvider).hostname;
  const get = (path: string) =>
    fetch(`${hostname}${path}`, { headers: { accept: "text/html" } });
  return { alepha, get };
};

const names = (alepha: Alepha) =>
  alepha.inject(ReactPageProvider).routes.map((it) => it.name);

describe("$page devOnly", () => {
  it("serves the page and its children outside production", async ({
    expect,
  }) => {
    const { alepha, get } = await start();

    const res = await get("/style-guide");
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("style guide");
    expect((await get("/lab/buttons")).status).toBe(200);
    expect((await get("/lab/inputs")).status).toBe(200);
    expect(names(alepha)).toEqual(
      expect.arrayContaining(["styleGuide", "lab", "buttons", "inputs"]),
    );
  });

  it("drops the page and every page nested under it in production", async ({
    expect,
  }) => {
    const { alepha, get } = await start({ NODE_ENV: "production" });

    expect((await get("/")).status).toBe(200);
    expect((await get("/style-guide")).status).toBe(404);
    expect((await get("/lab/buttons")).status).toBe(404);
    expect((await get("/lab/inputs")).status).toBe(404);
    expect((await get("/lab")).status).toBe(404);

    const registered = names(alepha);
    expect(registered).toContain("home");
    for (const name of ["styleGuide", "lab", "buttons", "inputs"]) {
      expect(registered).not.toContain(name);
    }
  });

  it("drops a page the build stripped, whatever NODE_ENV says", async ({
    expect,
  }) => {
    // What the production build leaves of a devOnly page: no code, and the
    // marker. A built server run with NODE_ENV=development (staging) must
    // not route it.
    class Built {
      home = $page({ path: "/", component: () => "home" });
      styleGuide = $page({
        path: "/style-guide",
        devOnly: true,
        component: undefined,
        [Symbol.for("alepha.page.stripped")]: true,
      } as Parameters<typeof $page>[0]);
    }
    const alepha = Alepha.create({
      env: { SERVER_PORT: 0, APP_SECRET: "test-secret" },
    }).with(AlephaReactRouter);
    alepha.inject(Built);
    await alepha.start();
    const hostname = alepha.inject(ServerProvider).hostname;

    const res = await fetch(`${hostname}/style-guide`, {
      headers: { accept: "text/html" },
    });
    expect(res.status).toBe(404);
    expect(names(alepha)).not.toContain("styleGuide");
    await alepha.stop();
  });
});
