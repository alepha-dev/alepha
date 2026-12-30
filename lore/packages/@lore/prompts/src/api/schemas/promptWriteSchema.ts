import {
  AGENT_JOB_MAX_TIMEOUT_SECONDS,
  AGENT_JOB_MIN_IDLE_SECONDS,
  AGENT_JOB_MIN_TIMEOUT_SECONDS,
  PROMPT_CHECKS,
  PROMPT_CONCURRENCIES,
  PROMPT_MAX_ARGS,
  agentRunSchema,
  agentRunSourceSchema,
  promptArgSchema,
} from "@lore/core/schemas";
import { type Infer, z } from "alepha";

/**
 * The fields of a prompt a write sets (#Q4274). On a built-in only `source`,
 * `ref`, `host`, `agentAccount`, `model` and `enabled` are writable; its title,
 * description, text, args and concurrency are refused. `null` clears an optional field.
 */
export const promptWriteSchema = z.object({
  title: z.string().min(1).max(120).optional(),
  description: z.string().max(2000).optional(),
  text: z.string().min(1).max(131_072).optional(),
  args: z.array(promptArgSchema).max(PROMPT_MAX_ARGS).optional(),
  source: agentRunSourceSchema.shape.source.unwrap().optional(),
  ref: agentRunSourceSchema.shape.ref.unwrap().nullable().optional(),
  host: agentRunSchema.shape.host.unwrap().nullable().optional(),
  agentAccount: agentRunSchema.shape.agentAccount
    .unwrap()
    .nullable()
    .optional(),
  agent: agentRunSchema.shape.agent.unwrap().nullable().optional(),
  model: agentRunSchema.shape.model.unwrap().nullable().optional(),
  enabled: z.boolean().optional(),
  /**
   * The trigger, in one word (#Q4277): `manual`, `event:<key>[,<key>]`,
   * `hourly`, `6h`, `daily@<h>`, `weekly@<day>@<h>`, or an event part and a
   * schedule part joined by a comma. Writable on a built-in.
   */
  on: z.string().max(1024).optional(),
  check: z.array(z.enum(PROMPT_CHECKS)).max(4).nullable().optional(),
  /**
   * A stored value per arg the trigger does not fill.
   */
  argValues: z
    .record(z.string().max(32), z.string().max(120))
    .nullable()
    .optional(),
  maxRunsPerHour: z.integer().min(1).max(60).optional(),
  maxRunsPerDay: z.integer().min(1).max(1000).optional(),
  /**
   * How long a triggered run whose event fills no item waits after a
   * burst's first event (#Q4501), in seconds; 0 starts it at once, `null`
   * returns to the default. Writable on a built-in.
   */
  settleSeconds: z.integer().min(0).max(3600).nullable().optional(),
  /**
   * A custom prompt's answer to a second run while one of the same args
   * runs (#Q4354): `queue` waits for it, `unique` refuses it. A built-in's
   * is Lore's.
   */
  concurrency: z.enum(PROMPT_CONCURRENCIES).optional(),
  /**
   * A run's time in seconds (#Q4344), on any prompt, built-in included,
   * within the ceiling every agent job has; `null` returns to the default.
   */
  timeoutSeconds: z
    .integer()
    .min(AGENT_JOB_MIN_TIMEOUT_SECONDS)
    .max(AGENT_JOB_MAX_TIMEOUT_SECONDS)
    .nullable()
    .optional(),
  /**
   * A run's idle window in seconds (#Q4718), on any prompt: how long its
   * agent may write nothing before Bay pokes it, then kills it; `null`
   * returns to Bay's default.
   */
  idleSeconds: z
    .integer()
    .min(AGENT_JOB_MIN_IDLE_SECONDS)
    .max(AGENT_JOB_MAX_TIMEOUT_SECONDS)
    .nullable()
    .optional(),
  /**
   * The pages it is pinned to (#Q4284), by key; writable on a built-in.
   */
  pins: z.array(z.string().max(32)).max(16).optional(),
  /**
   * The chat agent handle that posts this prompt's reply into a `room` arg
   * (#Q4900); `null` or empty clears it back to `lore`. Writable on a built-in.
   */
  chatAgent: z.string().max(40).nullable().optional(),
  /**
   * Whether this prompt is listed as a skill in chat sessions (#Q4901); true
   * by default, false hides it from chat. Writable on a built-in.
   */
  chatSkill: z.boolean().optional(),
  /**
   * The Lore CI pipeline a custom prompt's runs may start, by slug
   * (#Q6102); `null` clears it.
   */
  pipeline: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{0,63}$/)
    .nullable()
    .optional(),
  /**
   * The folio holding the project's rules for it (#Q6670), by reference
   * (`#F12`); `null` or empty clears it. Writable on a built-in, and needs
   * `folio:read`.
   */
  rules: z.string().max(32).nullable().optional(),
});

export type PromptWrite = Infer<typeof promptWriteSchema>;
