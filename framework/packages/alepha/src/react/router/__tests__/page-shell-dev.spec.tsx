import { Alepha } from "alepha";
import { AlephaServer, ServerProvider } from "alepha/server";
import { describe, it } from "vitest";

import { ssrManifestAtom } from "../atoms/ssrManifestAtom.ts";
import { $page, AlephaReactRouter } from "../index.ts";

/**
 * `alepha capacitor dev`: the session is in the WebView, so the server
 * answers a page with the shell's document and leaves the rest to it.
 */
describe("pages served as an app shell (#Q6189)", () => {
  let loads = 0;

  class App {
    home = $page({ path: "/", component: () => "Start your first project" });
    project = $page({
      path: "/projects/:id",
      loader: () => {
        loads++;
        throw new Error("nobody is signed in here");
      },
      component: () => "Project",
    });
  }

  const start = async (shell?: { viewport?: string }) => {
    const alepha = Alepha.create({
      env: { SERVER_PORT: 0, SERVER_HOST: "127.0.0.1", LOG_LEVEL: "silent" },
    })
      .with(AlephaServer)
      .with(AlephaReactRouter)
      .with(App);
    alepha.store.set(ssrManifestAtom, {
      devHead: '<script type="module" src="/src/main.browser.ts"></script>',
      shell,
    });
    await alepha.start();
    const origin = alepha.inject(ServerProvider).hostname;
    return { alepha, get: (path: string) => fetch(`${origin}${path}`) };
  };

  it("answers every page with the empty document and runs no loader", async ({
    expect,
  }) => {
    const { alepha, get } = await start({ viewport: "viewport-fit=cover" });
    loads = 0;

    for (const path of ["/", "/projects/12?tab=quests"]) {
      const res = await get(path);
      const html = await res.text();
      expect(res.status, path).toBe(200);
      expect(res.headers.get("content-type")).toContain("text/html");
      expect(html).toContain('<div id="root"></div>');
      expect(html).toContain("/src/main.browser.ts");
      expect(html).toContain("viewport-fit=cover");
    }
    expect(loads).toBe(0);
    await alepha.stop();
  });

  it("renders them otherwise", async ({ expect }) => {
    const { alepha, get } = await start();

    expect(await (await get("/")).text()).toContain("Start your first project");
    await alepha.stop();
  });
});
