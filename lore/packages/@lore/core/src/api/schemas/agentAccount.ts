import type { AgentAccountAgent, AgentAccountKind } from "./agentRegistry.ts";

/**
 * An agent account as the agent features read it (#Q4960): a row of
 * `accounts` whose provider is an agent (`claude`, `copilot`), with its
 * `config.kind` lifted out. It carries no secret: the one way to the
 * credential is `AgentAccountService.credentialOf`.
 *
 * The table it came from until #E206, `agent_accounts`, is
 * `LegacyAgentAccount`, read by the backfill only.
 */
export interface AgentAccount {
  id: string;
  projectId: number;
  createdAt: string;
  createdBy?: string;
  name: string;
  agent: AgentAccountAgent;
  kind: AgentAccountKind;
  hint: string;
  lastUsedAt?: string;
  revokedAt?: string;
}
