import { type Infer, z } from "alepha";

/**
 * What a member picks when starting an agent job (#Q4223, #Q4636): the Agent
 * host by slug, the agent account by name (or id), and the model passed to
 * the account's agent CLI. Each may be left out: the project's default host,
 * its default agent account, the CLI's own default model. The account
 * decides the agent.
 */
export const agentRunSchema = z.object({
  host: z.text({ maxLength: 64 }).optional(),
  agent: z.text({ maxLength: 32 }).optional(),
  agentAccount: z.text({ maxLength: 64 }).optional(),
  model: z
    .string()
    .regex(/^[a-z0-9][a-z0-9.-]{0,79}(?:\[1m\])?$/)
    .optional(),
});

export type AgentRun = Infer<typeof agentRunSchema>;

/**
 * The source a run asks for (#E173), on `lore agent run` and `agent_run`:
 * `none`, `read` (the code at `ref`, read-only) or `write` (a worktree on a
 * branch Lore names), and the ref, a branch, a tag, a commit or
 * `pull/<n>/head`. Absent, each kind of run has its default.
 */
export const agentRunSourceSchema = z.object({
  source: z.enum(["none", "read", "write"]).optional(),
  ref: z
    .string()
    .regex(/^[A-Za-z0-9_][A-Za-z0-9._/-]{0,199}$/)
    .optional(),
});

/**
 * One host a run may pick, as the agent entries offer them, and the agent
 * its default account runs.
 */
export const agentRunChoiceSchema = z.object({
  host: z.text({ maxLength: 64 }),
  agent: z.text({ maxLength: 32 }).optional(),
});

export type AgentRunChoice = Infer<typeof agentRunChoiceSchema>;

/**
 * A run as a service takes it: the host, agent account and model, and the source a
 * member asked for, if any (#E173).
 */
export type AgentRunRequest = AgentRun & {
  source?: { mode: "none" | "read" | "write"; ref?: string };
};
