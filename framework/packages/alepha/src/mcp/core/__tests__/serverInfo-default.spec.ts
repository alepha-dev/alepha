import { Alepha } from "alepha";
import { afterEach, describe, it } from "vitest";

import {
  AlephaMcp,
  MCP_LEGACY_PROTOCOL_VERSION,
  McpServerProvider,
} from "../index.ts";

/**
 * Who an MCP server says it is when the app says nothing: the app itself,
 * so a client lists it under its own name and icon, never as "Alepha MCP".
 */
describe("McpServerProvider: default serverInfo", () => {
  const bake = (name: string, version = "2.3.0") => {
    (globalThis as Record<string, unknown>).__ALEPHA_META__ = JSON.stringify({
      name,
      version,
      build: { runtime: "node", dev: false },
      framework: "0.27.1",
    });
  };

  const setup = (env: Record<string, string> = {}, favicon?: string) => {
    const alepha = Alepha.create({ env }).with(AlephaMcp);
    if (favicon) {
      alepha.store.set("alepha.react.ssr.manifest" as any, { favicon } as any);
    }
    return alepha.inject(McpServerProvider);
  };

  const initialize = async (mcp: McpServerProvider) => {
    const res = await mcp.handleMessage({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: MCP_LEGACY_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "c", version: "1" },
      },
    });
    const result = res?.result as Record<string, any> | undefined;
    return result?.serverInfo;
  };

  afterEach(() => {
    delete (globalThis as Record<string, unknown>).__ALEPHA_META__;
  });

  it("is alepha-mcp 1.0.0 when no build named the app", ({ expect }) => {
    expect(setup().serverInfo).toEqual({
      name: "alepha-mcp",
      version: "1.0.0",
    });
  });

  it("is the app's name, title and version once a build named it", async ({
    expect,
  }) => {
    bake("my-shop");
    const mcp = setup();

    expect(await initialize(mcp)).toEqual({
      name: "my-shop",
      title: "My Shop",
      version: "2.3.0",
    });
  });

  it("adds the website and the favicon as an absolute icon from PUBLIC_URL", ({
    expect,
  }) => {
    bake("elf");
    const mcp = setup(
      { PUBLIC_URL: "https://elf.example/" },
      "image/svg+xml:/favicon.svg",
    );

    expect(mcp.serverInfo).toEqual({
      name: "elf",
      title: "Elf",
      version: "2.3.0",
      websiteUrl: "https://elf.example",
      icons: [
        {
          src: "https://elf.example/favicon.svg",
          mimeType: "image/svg+xml",
          sizes: ["any"],
        },
      ],
    });
  });

  it("gives no icon without PUBLIC_URL, a relative one would not resolve", ({
    expect,
  }) => {
    bake("elf");
    const mcp = setup({}, "image/png:/favicon.png");

    expect(mcp.serverInfo).not.toHaveProperty("icons");
    expect(mcp.serverInfo).not.toHaveProperty("websiteUrl");
  });

  it("gives the website alone when the build found no favicon", ({
    expect,
  }) => {
    bake("elf");
    const mcp = setup({ PUBLIC_URL: "https://elf.example" });

    expect(mcp.serverInfo.websiteUrl).toBe("https://elf.example");
    expect(mcp.serverInfo).not.toHaveProperty("icons");
  });

  it("sends an assigned serverInfo as it is, nothing derived merged in", async ({
    expect,
  }) => {
    bake("elf");
    const mcp = setup(
      { PUBLIC_URL: "https://elf.example" },
      "image/svg+xml:/favicon.svg",
    );
    mcp.serverInfo = { name: "lore", version: "0.36.0" };

    expect(await initialize(mcp)).toEqual({ name: "lore", version: "0.36.0" });
  });
});
