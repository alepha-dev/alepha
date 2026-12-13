import { $hook, $inject, Alepha, z } from "alepha";
import { $action, ServerProvider } from "alepha/server";
import { describe, it } from "vitest";

import { ServerLinksProvider } from "../index.ts";

/**
 * An audience keeps the actions it owns out of `/api/_links` for every caller
 * it does not admit: a machine sees its API, a browser never does.
 */
class App {
  protected readonly links = $inject(ServerLinksProvider);

  public = $action({
    path: "/public",
    method: "GET",
    schema: { response: z.text() },
    handler: () => "PUBLIC",
  });

  machinePull = $action({
    path: "/machines/pull",
    method: "GET",
    schema: { response: z.text() },
    handler: () => "PULL",
  });

  onConfigure = $hook({
    on: "configure",
    handler: () => {
      this.links.registerAudience({
        name: "machines",
        owns: (link) => link.path.startsWith("/machines/"),
        admits: (authorization) => authorization === "Bearer mch_live_good",
      });
    },
  });
}

async function setup() {
  const alepha = Alepha.create().with(App).with(ServerLinksProvider);
  await alepha.start();
  const base = alepha.inject(ServerProvider).hostname;
  const links = (authorization?: string) =>
    fetch(`${base}/api/_links`, {
      headers: authorization ? { authorization } : {},
    }).then((res) => res.json());
  const schemas = (authorization?: string) =>
    fetch(`${base}/api/_links/schemas`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(authorization ? { authorization } : {}),
      },
      body: JSON.stringify({ actions: ["machinePull", "public"] }),
    }).then((res) => res.json());
  return { alepha, links, schemas };
}

describe("link audiences", () => {
  it("hides owned actions from an anonymous caller, even as restricted", async ({
    expect,
  }) => {
    const { links } = await setup();
    const data = await links();
    expect(data.actions.public).toBeDefined();
    expect(data.actions.machinePull).toBeUndefined();
    expect(data.restricted ?? []).not.toContain("machinePull");
  });

  it("hides them from a caller the audience does not admit", async ({
    expect,
  }) => {
    const { links } = await setup();
    const data = await links("Bearer lore_someone");
    expect(data.actions.machinePull).toBeUndefined();
  });

  it("lists them to an admitted caller, and caches the two apart", async ({
    expect,
  }) => {
    const { links } = await setup();
    expect((await links("Bearer mch_live_good")).actions.machinePull).toEqual(
      expect.objectContaining({ path: "/machines/pull" }),
    );
    // The anonymous registry, asked after, is not the machine's one.
    expect((await links()).actions.machinePull).toBeUndefined();
    expect((await links("Bearer mch_live_good")).actions.public).toBeDefined();
  });

  it("serves an owned action's schema to an admitted caller only", async ({
    expect,
  }) => {
    const { schemas } = await setup();
    expect(Object.keys(await schemas())).toEqual(["public"]);
    expect(Object.keys(await schemas("Bearer mch_live_good")).sort()).toEqual([
      "machinePull",
      "public",
    ]);
  });

  it("refuses an audience registered twice", async ({ expect }) => {
    const alepha = Alepha.create().with(ServerLinksProvider);
    const provider = alepha.inject(ServerLinksProvider);
    const audience = { name: "x", owns: () => false, admits: () => false };
    provider.registerAudience(audience);
    expect(() => provider.registerAudience(audience)).toThrow("twice");
  });
});
