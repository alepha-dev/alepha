import { describe, it } from "vitest";

import {
  AGENT_ACCOUNT_AGENTS,
  AGENT_ACCOUNT_KIND_SPECS,
  AGENT_ACCOUNT_KINDS,
  AGENT_IDS,
  AGENT_MODELS,
  AGENT_SPECS,
  agentHostStatusOf,
  agentKindSpecOf,
  agentPokeSemantics,
  agentSpecOf,
  agentSupportsSessions,
  DEFAULT_AGENT,
  modelBelongsTo,
} from "../src/schemas/index.ts";

/**
 * The shared agent registry (#Q4666, #Q4878): one source of truth for agent
 * CLIs and their account kinds across `@lore/core` and `@lore/prompts`.
 */
describe("agentRegistry", () => {
  it("derives agents, account agents, kinds and models consistently from the registry", ({
    expect,
  }) => {
    expect(AGENT_IDS).toEqual(Object.keys(AGENT_SPECS));
    expect(AGENT_IDS).toEqual(["claude", "copilot", "antigravity", "codex"]);
    expect(AGENT_ACCOUNT_AGENTS).toEqual(["claude", "copilot"]);
    expect(AGENT_ACCOUNT_KINDS).toEqual(Object.keys(AGENT_ACCOUNT_KIND_SPECS));
    expect(Object.keys(AGENT_MODELS)).toEqual(AGENT_IDS);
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
    expect(agentSpecOf("claude")?.signInCommand).toBe("claude auth login");
    expect(agentSpecOf("copilot")?.id).toBe("copilot");
    expect(agentSpecOf("antigravity")).toMatchObject({
      id: "antigravity",
      name: "Antigravity",
      hostOnly: true,
      signInCommand: "agy acp --login",
      sessions: true,
      poke: "waits",
      transcript: "acp",
    });
    expect(agentSpecOf("codex")).toMatchObject({
      name: "Codex",
      hostOnly: true,
      signInCommand: "codex-acp cli login --device-auth",
      sessions: true,
      poke: "waits",
      transcript: "acp",
    });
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

  it("reports session support, poke semantics and model membership (including live host models)", ({
    expect,
  }) => {
    expect(agentSupportsSessions("claude")).toBe(true);
    expect(agentSupportsSessions("copilot")).toBe(true);
    expect(agentSupportsSessions("antigravity")).toBe(true);
    expect(agentSupportsSessions(undefined)).toBe(false);
    expect(agentSupportsSessions("unknown")).toBe(false);

    expect(agentPokeSemantics("claude")).toBe("waits");
    expect(agentPokeSemantics("copilot")).toBe("interrupts");
    expect(agentPokeSemantics("antigravity")).toBe("waits");
    expect(agentPokeSemantics(undefined)).toBe("waits");
    expect(agentPokeSemantics("unknown")).toBe("waits");

    expect(modelBelongsTo("claude", "claude-opus")).toBe(true);
    expect(modelBelongsTo("copilot", "auto")).toBe(true);
    expect(modelBelongsTo("antigravity", "gemini-4-neon-high")).toBe(true);
    expect(modelBelongsTo("antigravity", "gemini-4-neon")).toBe(true);
    expect(modelBelongsTo("antigravity", "claude-opus-5-5-high")).toBe(true);
    expect(modelBelongsTo("antigravity", "future-model-9")).toBe(false);
    expect(
      modelBelongsTo("antigravity", "future-model-9", [
        { id: "future-model-9" },
      ]),
    ).toBe(true);
    expect(modelBelongsTo("codex", "gpt-sol")).toBe(true);
    expect(modelBelongsTo("codex", "gpt-9-nova")).toBe(true);
    expect(modelBelongsTo("codex", "claude-opus-5-5")).toBe(false);
    expect(modelBelongsTo("toString", "auto")).toBe(false);
  });

  it("names Codex's sign-in on a host where it is signed out (#Q6073)", ({
    expect,
  }) => {
    const host = (signedIn: boolean) =>
      agentHostStatusOf({
        agentHost: true,
        jobsTools: [
          {
            name: "codex",
            kind: "agent",
            found: true,
            version: "@agentclientprotocol/codex-acp 2.16.1",
            signedIn,
          },
        ],
      });
    expect(host(true)).toEqual({ status: "available" });
    expect(host(false)).toEqual({
      status: "unavailable",
      error:
        "Codex is signed out on this host: run codex-acp cli login --device-auth",
    });
  });

  it("treats signed-out host-only agents as unavailable in agentHostStatusOf while keeping dual agents available", ({
    expect,
  }) => {
    expect(
      agentHostStatusOf({
        agentHost: true,
        jobsTools: [
          {
            name: "antigravity",
            kind: "agent",
            found: true,
            version: "1.5.27",
            signedIn: false,
          },
        ],
      }),
    ).toEqual({
      status: "unavailable",
      error: "Antigravity is signed out on this host: run agy acp --login",
    });

    expect(
      agentHostStatusOf({
        agentHost: true,
        jobsTools: [
          {
            name: "antigravity",
            kind: "agent",
            found: true,
            version: "1.5.27",
            signedIn: true,
          },
        ],
      }),
    ).toEqual({ status: "available" });

    // Dual agents remain available when signed out locally because project accounts sign them in.
    expect(
      agentHostStatusOf({
        agentHost: true,
        jobsTools: [
          {
            name: "antigravity",
            kind: "agent",
            found: true,
            version: "1.5.27",
            signedIn: false,
          },
          {
            name: "claude",
            kind: "agent",
            found: true,
            version: "2.1.332",
            signedIn: false,
          },
        ],
      }),
    ).toEqual({ status: "available" });
  });
});
