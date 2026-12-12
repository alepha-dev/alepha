import { $inject } from "alepha";
import { BadRequestError } from "alepha/server";

import {
  AGENT_ACCOUNT_KIND_SPECS,
  type AgentAccountKind,
} from "../schemas/agentRegistry.ts";
import { AccountProviderRegistry } from "./AccountProviderRegistry.ts";

/**
 * The agent account providers (#Q4960, epic #E206): `claude` and `copilot`,
 * each serving `agent`, with the kind of credential in `config.kind` (the
 * kinds of `AGENT_ACCOUNT_KIND_SPECS`, whose environment variables Bay
 * passes them in). `antigravity` is not one: it signs in on its host only
 * (`hostOnly`), so it holds no account.
 *
 * Neither verifies: a subscription token or an API key is proven by the job
 * that spends it, which fails with the agent's own message.
 *
 * Registers itself with `AccountProviderRegistry`; the module lists it, and
 * `AgentAccountService` injects it, so a spec booting either has both.
 */
export class AgentAccountProviders {
  protected readonly registry = $inject(AccountProviderRegistry);

  constructor() {
    this.registry.register({
      id: "claude",
      label: "Claude",
      capabilities: ["agent"],
      secret: "required",
      config: (config) => this.configOf("claude", config, "subscription"),
    });
    this.registry.register({
      id: "copilot",
      label: "Copilot",
      capabilities: ["agent"],
      secret: "required",
      config: (config) => this.configOf("copilot", config, "github_token"),
    });
  }

  /**
   * The config an agent account keeps: its `kind`, one of the agent's own,
   * or the agent's first kind when none is given.
   */
  public configOf(
    agent: string,
    config: Record<string, unknown>,
    fallback: AgentAccountKind,
  ): Record<string, unknown> {
    const kind = typeof config.kind === "string" ? config.kind : fallback;
    const spec = Object.hasOwn(AGENT_ACCOUNT_KIND_SPECS, kind)
      ? AGENT_ACCOUNT_KIND_SPECS[kind as AgentAccountKind]
      : undefined;
    if (!spec || spec.agent !== agent) {
      const kinds = Object.values(AGENT_ACCOUNT_KIND_SPECS)
        .filter((it) => it.agent === agent)
        .map((it) => it.kind);
      throw new BadRequestError(
        `A ${agent} account is of kind ${kinds.join(" or ")}, not ${kind}`,
      );
    }
    return { ...config, kind };
  }
}
