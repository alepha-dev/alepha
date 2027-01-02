import {
  $hook,
  Alepha,
  RuntimeRulesProvider,
  type RuntimeUnit,
  RuntimeViolationRecorder,
  z,
} from "alepha";
import { $entity, $repository, AlephaOrm, db } from "alepha/orm";
import {
  $action,
  ServerEventLoopProbe,
  ServerProvider,
  serverRulesOptions,
} from "alepha/server";
import { describe, it } from "vitest";

import {
  AlephaMcp,
  MCP_LEGACY_PROTOCOL_VERSION,
  StreamableHttpMcpTransport,
} from "../index.ts";
import { $prompt } from "../primitives/$prompt.ts";
import { $resource } from "../primitives/$resource.ts";
import { $resourceTemplate } from "../primitives/$resourceTemplate.ts";
import { $tool } from "../primitives/$tool.ts";

const itemsEntity = $entity({
  name: "mcp_rule_items",
  schema: z.object({
    id: db.primaryKey(z.integer()),
    name: z.text(),
  }),
});

/**
 * Hold the event loop for `ms`, simulating synchronous JSON serialization or
 * parsing work during an MCP tool call.
 */
const blockLoop = (ms: number) => {
  const until = performance.now() + ms;
  while (performance.now() < until) {
    // spin
  }
};

class ObservedUnits {
  public readonly ends: Array<{ route: string; unit: RuntimeUnit }> = [];

  protected readonly onEnd = $hook({
    on: "server:response:end",
    handler: ({ unit }) => {
      this.ends.push({ route: unit.route, unit });
    },
  });
}

class McpFixtures {
  protected readonly items = $repository(itemsEntity);

  big_payload = $tool({
    description: "Returns a large string payload",
    schema: { params: z.object({}), result: z.string() },
    handler: async () => "x".repeat(4_000),
  });

  big_payload_allowed = $tool({
    description: "Returns a large string payload with a reasoned override",
    rules: {
      "response.too-large": {
        limit: 50_000,
        reason: "returns an inline preview payload",
      },
    },
    schema: { params: z.object({}), result: z.string() },
    handler: async () => "x".repeat(4_000),
  });

  slow_tool = $tool({
    description: "Waits briefly before answering",
    schema: { params: z.object({}), result: z.text() },
    handler: async () => {
      await new Promise((resolve) => setTimeout(resolve, 40));
      return "done";
    },
  });

  blocking_tool = $tool({
    description: "Blocks the event loop synchronously",
    schema: { params: z.object({}), result: z.text() },
    handler: async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      blockLoop(120);
      return "blocked";
    },
  });

  chatty_db_tool = $tool({
    description: "Executes repeated DB queries in a loop",
    schema: { params: z.object({}), result: z.integer() },
    handler: async () => {
      for (let i = 0; i < 12; i++) {
        await this.items.findMany({ where: { id: { eq: i } }, limit: 1 });
      }
      return 12;
    },
  });

  action_big = $action({
    method: "GET",
    path: "/mcp-action-big",
    description: "Returns a large string payload from an action",
    mcp: { name: "action_big_tool" },
    rules: {
      "response.too-large": {
        limit: 50_000,
        reason: "action override propagates to MCP tool calls",
      },
    },
    schema: { response: z.string() },
    handler: () => "y".repeat(4_000),
  });

  reviewPrompt = $prompt({
    name: "code_review",
    description: "Slow review prompt",
    handler: async () => {
      await new Promise((resolve) => setTimeout(resolve, 40));
      return [{ role: "user", content: "review" }];
    },
  });

  readmeResource = $resource({
    uri: "doc://readme",
    name: "Project README",
    handler: async () => ({ text: "x".repeat(4_000) }),
  });

  folioTemplate = $resourceTemplate({
    uriTemplate: "folio://{projectId}/{shortId}",
    name: "folio",
    handler: async () => ({ text: "x".repeat(4_000) }),
  });
}

const rpcPost = async (
  baseUrl: string,
  method: string,
  params: Record<string, unknown> = {},
) => {
  const res = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "mcp-protocol-version": MCP_LEGACY_PROTOCOL_VERSION,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  return { status: res.status, json: await res.json() };
};

const boot = async (configure?: (alepha: Alepha) => void) => {
  const alepha = Alepha.create({
    env: {
      LOG_LEVEL: "error",
      SERVER_PORT: 0,
      DATABASE_URL: ":memory:",
    },
  })
    .with(AlephaOrm)
    .with(AlephaMcp)
    .with(StreamableHttpMcpTransport)
    .with(ObservedUnits)
    .with(McpFixtures);

  const violations = alepha.inject(RuntimeViolationRecorder);
  alepha.inject(RuntimeRulesProvider).options.coldStart = false;
  configure?.(alepha);
  await alepha.start();

  return {
    alepha,
    violations,
    observed: alepha.inject(ObservedUnits),
    probe: alepha.inject(ServerEventLoopProbe),
    baseUrl: alepha.inject(ServerProvider).hostname,
  };
};

describe("MCP HTTP runtime rules attribution (#Q5529)", () => {
  it("attributes response.too-large to the invoked $tool and honors per-tool rules overrides", async ({
    expect,
  }) => {
    const { alepha, violations, baseUrl } = await boot((app) => {
      app.store.mut(serverRulesOptions, (current) => ({
        ...current,
        "response.too-large": {
          ...current["response.too-large"],
          enabled: true,
          limit: 1_000,
        },
      }));
    });
    try {
      await rpcPost(baseUrl, "tools/call", {
        name: "big_payload",
        arguments: {},
      });
      const violation = violations.expectOne("response.too-large");
      expect(violation).toMatchObject({
        route: "/mcp/tools/big_payload",
        method: "POST",
        limit: 1_000,
        unit: "bytes",
      });

      violations.clear();
      await rpcPost(baseUrl, "tools/call", {
        name: "big_payload_allowed",
        arguments: {},
      });
      violations.expectNone("response.too-large");

      // `$action({ mcp, rules })` propagates its overrides to MCP calls too.
      violations.clear();
      await rpcPost(baseUrl, "tools/call", {
        name: "action_big_tool",
        arguments: {},
      });
      violations.expectNone("response.too-large");
    } finally {
      await alepha.stop();
    }
  });

  it("attributes request.slow-action to the invoked tool, prompt, and protocol method", async ({
    expect,
  }) => {
    const { alepha, violations, baseUrl } = await boot((app) => {
      app.store.mut(serverRulesOptions, (current) => ({
        ...current,
        "request.slow-action": {
          ...current["request.slow-action"],
          enabled: true,
          limit: 20,
        },
      }));
    });
    try {
      await rpcPost(baseUrl, "tools/call", {
        name: "slow_tool",
        arguments: {},
      });
      expect(violations.expectOne("request.slow-action")).toMatchObject({
        route: "/mcp/tools/slow_tool",
        method: "POST",
      });

      violations.clear();
      await rpcPost(baseUrl, "prompts/get", {
        name: "code_review",
        arguments: {},
      });
      expect(violations.expectOne("request.slow-action")).toMatchObject({
        route: "/mcp/prompts/code_review",
        method: "POST",
      });
    } finally {
      await alepha.stop();
    }
  });

  it("attributes db.repeated-query to the invoked MCP tool", async ({
    expect,
  }) => {
    const { alepha, violations, baseUrl } = await boot();
    try {
      await rpcPost(baseUrl, "tools/call", {
        name: "chatty_db_tool",
        arguments: {},
      });
      const violation = violations.expectOne("db.repeated-query");
      expect(violation).toMatchObject({
        route: "/mcp/tools/chatty_db_tool",
        method: "POST",
      });
    } finally {
      await alepha.stop();
    }
  });

  it("attributes loop.blocked to the invoked MCP tool instead of bare POST /mcp", async ({
    expect,
  }) => {
    const { alepha, violations, probe, baseUrl } = await boot((app) => {
      app.store.mut(serverRulesOptions, (current) => ({
        ...current,
        "loop.blocked": {
          ...current["loop.blocked"],
          enabled: true,
          limit: 50,
        },
      }));
    });
    try {
      // A starved machine must not read as "not running": no route then.
      probe.options.idleCpuRatio = 0;
      probe.start();
      await rpcPost(baseUrl, "tools/call", {
        name: "blocking_tool",
        arguments: {},
      });
      await expect.poll(() => violations.of("loop.blocked").length).toBe(1);
      expect(violations.expectOne("loop.blocked")).toMatchObject({
        route: "/mcp/tools/blocking_tool",
        method: "POST",
        context: { inFlight: 1, stack: "none" },
      });
    } finally {
      await alepha.stop();
    }
  });

  it("never leaks unknown tool/prompt names, unknown methods, or raw resource URIs into unit.route", async ({
    expect,
  }) => {
    const { alepha, observed, violations, baseUrl } = await boot((app) => {
      app.store.mut(serverRulesOptions, (current) => ({
        ...current,
        "response.too-large": {
          ...current["response.too-large"],
          enabled: true,
          limit: 1_000,
        },
      }));
    });
    try {
      await rpcPost(baseUrl, "tools/call", {
        name: "evil_unknown?token=secret#frag",
        arguments: {},
      });
      expect(observed.ends.at(-1)?.route).toBe("/mcp/tools/call");

      await rpcPost(baseUrl, "prompts/get", {
        name: "unknown_prompt?secret=1#hash",
        arguments: {},
      });
      expect(observed.ends.at(-1)?.route).toBe("/mcp/prompts/get");

      await rpcPost(baseUrl, "resources/read", {
        uri: "secret://tenant/42?token=abc#frag",
      });
      expect(observed.ends.at(-1)?.route).toBe("/mcp/resources/read");

      // Registered resource template uses its bounded template name, never the raw URI.
      violations.clear();
      await rpcPost(baseUrl, "resources/read", {
        uri: "folio://3/999",
      });
      expect(observed.ends.at(-1)?.route).toBe("/mcp/resources/folio");
      expect(violations.expectOne("response.too-large")).toMatchObject({
        route: "/mcp/resources/folio",
        method: "POST",
      });

      // Registered concrete resource normalizes spaces and excludes `?`/`#`.
      violations.clear();
      await rpcPost(baseUrl, "resources/read", {
        uri: "doc://readme",
      });
      expect(observed.ends.at(-1)?.route).toBe("/mcp/resources/Project-README");
      expect(violations.expectOne("response.too-large")).toMatchObject({
        route: "/mcp/resources/Project-README",
        method: "POST",
      });

      // Unknown JSON-RPC method stays on bare `/mcp`.
      await rpcPost(baseUrl, "attacker/method?x=1#y", {});
      expect(observed.ends.at(-1)?.route).toBe("/mcp");

      // Protocol method refines to `/mcp/<method>`.
      await rpcPost(baseUrl, "tools/list", {});
      expect(observed.ends.at(-1)?.route).toBe("/mcp/tools/list");
    } finally {
      await alepha.stop();
    }
  });

  it("refuses $tool rules overrides declared without a reason", async ({
    expect,
  }) => {
    class BadTool {
      bad = $tool({
        description: "Missing reason",
        rules: {
          "response.too-large": {
            limit: 10_000,
            reason: "   ",
          },
        },
        handler: async () => "ok",
      });
    }

    const alepha = Alepha.create({ env: { LOG_LEVEL: "error" } }).with(
      AlephaMcp,
    );

    expect(() => alepha.with(BadTool)).toThrow(
      /Runtime rule override 'response\.too-large' on mcp tool bad has no reason/,
    );
  });
});
