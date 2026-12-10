import { $hook, Alepha } from "alepha";
import { describe, it } from "vitest";

import {
  $tool,
  AlephaMcp,
  type McpToolDescriptor,
  McpServerProvider,
} from "../index.ts";

class Tools {
  publicTool = $tool({
    name: "public_tool",
    description: "Visible to every caller",
    handler: async () => ({ ok: true }),
  });

  restrictedTool = $tool({
    name: "restricted_tool",
    description: "Hidden from scoped callers",
    handler: async () => ({ ok: true }),
  });

  extraTool = $tool({
    name: "extra_tool",
    description: "Also visible to every caller",
    handler: async () => ({ ok: true }),
  });
}

class ListFilter {
  filter = $hook({
    on: "mcp:tool:list:before",
    handler: (payload) => {
      const caller = payload.context?.data as { scoped?: boolean } | undefined;
      if (caller?.scoped) {
        payload.tools = payload.tools.filter(
          (tool) => tool.name !== "restricted_tool",
        );
      }
    },
  });
}

/**
 * `mcp:tool:list:before` lets an application filter the tool descriptors returned by
 * `tools/list` per caller, before pagination.
 */
describe("mcp:tool:list:before", () => {
  const boot = async (pageSize?: number) => {
    const alepha = Alepha.create().with(AlephaMcp).with(Tools).with(ListFilter);
    await alepha.start();
    const server = alepha.inject(McpServerProvider);
    if (pageSize !== undefined) {
      server.pageSize = pageSize;
    }
    const list = (data?: Record<string, unknown>, cursor?: string) =>
      server.handleMessage(
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/list",
          params: cursor ? { cursor } : {},
        },
        data ? { data } : undefined,
      );
    return { alepha, list };
  };

  it("narrows tools/list for matching callers without affecting others", async ({
    expect,
  }) => {
    const { list } = await boot();

    const full = await list({ scoped: false });
    const fullNames = (
      (full?.result as { tools?: McpToolDescriptor[] } | undefined)?.tools ?? []
    ).map((t) => t.name);
    expect(fullNames).toEqual(["public_tool", "restricted_tool", "extra_tool"]);

    const scoped = await list({ scoped: true });
    const scopedNames = (
      (scoped?.result as { tools?: McpToolDescriptor[] } | undefined)?.tools ??
      []
    ).map((t) => t.name);
    expect(scopedNames).toEqual(["public_tool", "extra_tool"]);
  });

  it("filters before pagination so pages stay full and cursors match", async ({
    expect,
  }) => {
    const { list } = await boot(1);

    const first = await list({ scoped: true });
    const firstResult = first?.result as {
      tools: McpToolDescriptor[];
      nextCursor?: string;
    };
    expect(firstResult.tools.map((t) => t.name)).toEqual(["public_tool"]);
    expect(firstResult.nextCursor).toBeDefined();

    const second = await list({ scoped: true }, firstResult.nextCursor);
    const secondResult = second?.result as {
      tools: McpToolDescriptor[];
      nextCursor?: string;
    };
    expect(secondResult.tools.map((t) => t.name)).toEqual(["extra_tool"]);
    expect(secondResult.nextCursor).toBeUndefined();
  });
});
