import { type Infer, z } from "alepha";

import { promptArgSchema } from "./promptArgSchema.ts";
import { promptRulesSchema } from "./promptRulesSchema.ts";
import {
  PROMPT_CHECKS,
  PROMPT_CONCURRENCIES,
  PROMPT_SOURCES,
} from "./promptValues.ts";

/**
 * A prompt as the API answers it (#Q4274): a built-in merged with the
 * project's row configuring it, or a custom prompt. `text` and `args` of a
 * built-in are the registry's, frozen.
 */
export const promptResourceSchema = z.object({
  name: z.text({ maxLength: 64 }),
  builtin: z.boolean(),
  title: z.text({ maxLength: 120 }),
  description: z.string().max(2000),
  args: z.array(promptArgSchema),
  text: z.string().max(131_072),
  source: z.enum(PROMPT_SOURCES),
  ref: z.text({ maxLength: 200 }).optional(),
  host: z.text({ maxLength: 64 }).optional(),
  /**
   * Explicit host-login agent (`antigravity`, `claude`, ...; #E201), mutually
   * exclusive with `agentAccount`.
   */
  agent: z.text({ maxLength: 32 }).optional(),
  /** The agent account its runs use, by name (#Q4636): absent, the default. */
  agentAccount: z.text({ maxLength: 64 }).optional(),
  model: z.text({ maxLength: 96 }).optional(),
  enabled: z.boolean(),
  /**
   * What a run needs beyond `machine:read`, and how long it may take.
   */
  permission: z.text({ maxLength: 64 }),
  timeoutSeconds: z.integer(),
  /**
   * Its runs' idle window in seconds (#Q4718), when the project set one:
   * absent, Bay's default of 20 minutes.
   */
  idleSeconds: z.integer().optional(),
  createdBy: z.uuid().optional(),
  updatedAt: z.datetime().optional(),
  /**
   * Its trigger (#Q4277): `on` in one word, `manual` when it has none, what
   * it checks first, the values stored for its args, its ceilings, and what
   * its last runs did.
   */
  on: z.string(),
  check: z.array(z.enum(PROMPT_CHECKS)).optional(),
  argValues: z.record(z.string(), z.string()).optional(),
  maxRunsPerHour: z.integer(),
  maxRunsPerDay: z.integer(),
  /**
   * A second run while one of the same args runs (#Q4354): `queue` waits for
   * it, `unique` is refused.
   */
  concurrency: z.enum(PROMPT_CONCURRENCIES),
  /**
   * How long a triggered run whose event fills no item waits after a
   * burst's first event (#Q4501), in seconds: 0 starts it at once.
   */
  settleSeconds: z.integer(),
  nextRunAt: z.string().optional(),
  lastRunAt: z.string().optional(),
  lastJobId: z.uuid().optional(),
  lastJobSessionRoomId: z.uuid().optional(),
  lastSkippedAt: z.string().optional(),
  lastSkippedReason: z.string().optional(),
  consecutiveFailures: z.integer(),
  /**
   * The pages it is pinned to (#Q4284), by key.
   */
  pins: z.array(z.text({ maxLength: 32 })),
  /**
   * Per-page item statuses where this prompt is offered when pinned (#Q5401),
   * absent when every status accepted by its arg applies.
   */
  pinStatuses: z
    .record(z.text({ maxLength: 32 }), z.array(z.text({ maxLength: 32 })))
    .optional(),
  /**
   * The bot handle that posts this prompt's reply into a `room` arg
   * (#Q4900); absent means `lore`.
   */
  chatAgent: z.text({ maxLength: 40 }).optional(),
  /**
   * The job-mode bot that runs it, by handle (#E240): a built-in's own
   * when it names one; absent, `job`, as for every custom prompt.
   */
  bot: z.text({ maxLength: 40 }).optional(),
  /**
   * Whether this prompt is listed as a skill in chat sessions (#Q4901); true
   * by default, false hides it from chat.
   */
  chatSkill: z.boolean().optional(),
  /**
   * `batch`: a run works on one `b/<job>` branch, one commit per quest
   * (#Q5816): a built-in that says so, or a prompt duplicated from one
   * (#Q5830).
   */
  branch: z.enum(["batch"]).optional(),
  /**
   * The Lore CI pipeline its runs may start with `ci_dispatch`, by slug
   * (#Q6102): absent, a run starts none.
   */
  pipeline: z.text({ maxLength: 64 }).optional(),
  /**
   * The folio holding the project's own rules for it (#Q6670), whose text
   * every run and copy carries: absent, none.
   */
  rules: promptRulesSchema.optional(),
});

export type PromptResource = Infer<typeof promptResourceSchema>;
