import { describe, it } from "vitest";

import {
  AGENT_ACCOUNT_AGENTS,
  AGENT_ACCOUNT_KIND_SPECS,
  AGENT_ACCOUNT_KINDS,
  AGENT_MODELS,
  AGENT_SPECS,
  agentKindSpecOf,
  agentPokeSemantics,
  agentSpecOf,
  agentSupportsSessions,
  DEFAULT_AGENT,
  modelBelongsTo,
} from "../src/schemas/index.ts";

/**
 * The shared agent registry (#Q4666): one source of truth for agent CLIs and
 * their account kinds across `@lore/core` and `@lore/prompts`.
 */
describe("agentRegistry", () => {
  it("derives agents, kinds and models consistently from the registry", ({
    expect,
  }) => {
    expect(AGENT_ACCOUNT_AGENTS).toEqual(Object.keys(AGENT_SPECS));
    expect(AGENT_ACCOUNT_KINDS).toEqual(Object.keys(AGENT_ACCOUNT_KIND_SPECS));
    expect(Object.keys(AGENT_MODELS)).toEqual(AGENT_ACCOUNT_AGENTS);
    expect(AGENT_ACCOUNT_AGENTS).toContain(DEFAULT_AGENT);

    for (const kind of AGENT_ACCOUNT_KINDS) {
      const spec = AGENT_ACCOUNT_KIND_SPECS[kind];
      expect(spec.kind).toBe(kind);
      expect(AGENT_ACCOUNT_AGENTS).toContain(spec.agent);
      expect(spec.env).toMatch(/^[A-Z0-9_]+$/);
      expect(spec.cliFlag).toMatch(/^--[a-z0-9-]+$/);
      expect(spec.eventDescription.length).toBeGreaterThan(0);
    }
  });

  it("looks up specs safely without matching Object.prototype keys", ({
    expect,
  }) => {
    expect(agentSpecOf("claude")?.id).toBe("claude");
    expect(agentSpecOf("copilot")?.id).toBe("copilot");
    expect(agentSpecOf(undefined)).toBeUndefined();
    expect(agentSpecOf("unknown")).toBeUndefined();
    expect(agentSpecOf("toString")).toBeUndefined();
    expect(agentSpecOf("constructor")).toBeUndefined();

    expect(agentKindSpecOf("subscription")?.env).toBe(
      "CLAUDE_CODE_OAUTH_TOKEN",
    );
    expect(agentKindSpecOf("api_key")?.env).toBe("ANTHROPIC_API_KEY");
    expect(agentKindSpecOf("github_token")?.env).toBe("COPILOT_GITHUB_TOKEN");
    expect(agentKindSpecOf(undefined)).toBeUndefined();
    expect(agentKindSpecOf("toString")).toBeUndefined();
  });

  it("reports session support, poke semantics and model membership", ({
    expect,
  }) => {
    expect(agentSupportsSessions("claude")).toBe(true);
    expect(agentSupportsSessions("copilot")).toBe(false);
    expect(agentSupportsSessions(undefined)).toBe(false);
    expect(agentSupportsSessions("unknown")).toBe(false);

    expect(agentPokeSemantics("claude")).toBe("waits");
    expect(agentPokeSemantics("copilot")).toBe("interrupts");
    expect(agentPokeSemantics(undefined)).toBe("waits");
    expect(agentPokeSemantics("unknown")).toBe("waits");

    expect(modelBelongsTo("claude", "claude-opus")).toBe(true);
    expect(modelBelongsTo("copilot", "auto")).toBe(true);
    expect(modelBelongsTo("toString", "auto")).toBe(false);
  });
});
