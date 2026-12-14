import { Alepha } from "alepha";
import { MemoryDestinationProvider } from "alepha/logger";
import { describe, it } from "vitest";

import { $resource, $tool, AlephaMcp, McpServerProvider } from "../index.ts";

class Server {
  echo = $tool({
    description: "Echoes",
    handler: async () => "ok",
  });

  broken = $resource({
    uri: "test://broken",
    handler: async () => {
      throw new Error("disk on fire");
    },
  });
}

/**
 * A request the caller got wrong (a tool removed since its client listed
 * them, an unknown method) is answered with its JSON-RPC error and logged as
 * a warning: logged at error level, a stale client's call became an error
 * group in an app reporting its errors (#Q5126). A failure of the server's
 * own stays an error, with its stack.
 */
describe("MCP protocol errors log at a level set by whose fault they are", () => {
  const boot = async () => {
    const alepha = Alepha.create().with(AlephaMcp).with(Server);
    await alepha.start();
    const logs = alepha.inject(MemoryDestinationProvider);
    const send = (method: string, params: Record<string, unknown>) =>
      alepha.inject(McpServerProvider).handleMessage({
        jsonrpc: "2.0",
        id: 1,
        method,
        params,
      });
    return { logs, send };
  };

  it("answers an unknown tool -32602 and logs it at warn, never at error", async ({
    expect,
  }) => {
    const { logs, send } = await boot();

    const response = await send("tools/call", {
      name: "removed_tool",
      arguments: {},
    });

    expect(response?.error?.code).toBe(-32602);
    expect(logs.wasLogged("MCP request refused", "WARN")).toBe(true);
    expect(logs.logs.some((it) => it.level === "ERROR")).toBe(false);
    const entry = logs.logs.find((it) => it.message === "MCP request refused");
    expect(entry?.data).toMatchObject({
      name: "MCP_TOOL_NOT_FOUND",
      message: expect.stringContaining("removed_tool"),
    });
  });

  it("logs an unknown method at warn", async ({ expect }) => {
    const { logs, send } = await boot();

    const response = await send("nothing/here", {});

    expect(response?.error?.code).toBe(-32601);
    expect(logs.wasLogged("MCP request refused", "WARN")).toBe(true);
    expect(logs.logs.some((it) => it.level === "ERROR")).toBe(false);
  });

  it("keeps a failure of the server's own at error", async ({ expect }) => {
    const { logs, send } = await boot();

    const response = await send("resources/read", { uri: "test://broken" });

    expect(response?.error?.code).toBe(-32603);
    expect(logs.wasLogged("MCP request failed", "ERROR")).toBe(true);
    expect(logs.wasLogged("MCP request refused", "WARN")).toBe(false);
  });
});
