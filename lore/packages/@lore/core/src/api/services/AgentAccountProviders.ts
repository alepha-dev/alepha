import { $inject } from "alepha";
import { BadRequestError } from "alepha/server";

import {
  AGENT_ACCOUNT_KIND_SPECS,
  type AgentAccountKind,
} from "../schemas/agentRegistry.ts";
import {
  type AccountVerification,
  type AccountVerifyInput,
  AccountProviderRegistry,
} from "./AccountProviderRegistry.ts";
import { AnthropicKeyProbe } from "./AnthropicKeyProbe.ts";
import { CopilotQuotaProbe } from "./CopilotQuotaProbe.ts";

/**
 * The agent account providers (#Q4960, epic #E206): `claude` and `copilot`,
 * each serving `agent`, with the kind of credential in `config.kind` (the
 * kinds of `AGENT_ACCOUNT_KIND_SPECS`, whose environment variables Bay
 * passes them in). `antigravity` is not one: it signs in on its host only
 * (`hostOnly`), so it holds no account.
 *
 * A `claude` API key (`api_key`) is checked with Anthropic when it is added,
 * rotated or verified again (`AnthropicKeyProbe`, #Q5116), so a key Anthropic
 * refuses reads `invalid` from the start rather than on its first job.
 *
 * A Copilot account's month is read from GitHub with its token
 * (`CopilotQuotaProbe`, #Q5297), never to judge the token.
 *
 * A subscription token (`subscription`) and a Copilot token are not checked:
 * the job that spends one proves it, failing with the agent's own message.
 * A subscription token is an OAuth token for Claude Code, not an API key,
 * and Anthropic documents no endpoint that answers whether one is valid
 * without spending it on a request; calling the Messages API with it would
 * use the subscriber's quota and depend on an undocumented header. Such an
 * account reads `active`, as it did before any check: verifying it again
 * also clears an `invalid` left from when it was mistyped as an API key.
 *
 * Registers itself with `AccountProviderRegistry`; the module lists it, and
 * `AgentAccountService` injects it, so a spec booting either has both.
 */
export class AgentAccountProviders {
  protected readonly registry = $inject(AccountProviderRegistry);
  protected readonly anthropic = $inject(AnthropicKeyProbe);
  protected readonly copilot = $inject(CopilotQuotaProbe);

  constructor() {
    this.registry.register({
      id: "claude",
      label: "Claude",
      capabilities: ["agent"],
      secret: "required",
      config: (config) => this.configOf("claude", config, "subscription"),
      verify: (input) => this.verifyClaude(input),
    });
    this.registry.register({
      id: "copilot",
      label: "Copilot",
      capabilities: ["agent"],
      secret: "required",
      config: (config) => this.configOf("copilot", config, "github_token"),
      quota: async (input) =>
        input.secret ? this.copilot.read(input.secret) : undefined,
    });
  }

  /**
   * Checks a `claude` account's API key with Anthropic; a subscription token
   * is left unchecked (see the class doc).
   */
  public async verifyClaude(
    input: AccountVerifyInput,
  ): Promise<AccountVerification> {
    if (input.config.kind !== "api_key") return { status: "active" };
    if (!input.secret) {
      return { status: "invalid", message: "This account holds no key" };
    }
    return this.anthropic.check(input.secret);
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
