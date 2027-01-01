import {
  AGENT_JOB_DEFAULT_IDLE_SECONDS,
  AGENT_JOB_MAX_TIMEOUT_SECONDS,
  AGENT_JOB_MIN_IDLE_SECONDS,
  AGENT_JOB_MIN_TIMEOUT_SECONDS,
  PROMPT_CHECKS,
  PROMPT_CONCURRENCIES,
  PROMPT_SOURCES,
  projectParamsSchema,
  promptResourceSchema,
} from "@lore/core/schemas";
import { z } from "alepha";

/*
 * The `prompt_*` tools' params and results (#Q4282), one family: each param
 * is named as its `lore prompt` flag, which `mcp-cli-parity.spec.ts` checks.
 */

const name = z
  .text({ maxLength: 64 })
  .describe("The prompt's name: a built-in's (work-quest) or a custom one's.");

const args = z
  .array(z.text({ maxLength: 200 }))
  .max(4)
  .describe(
    "The prompt's args, each `name:type` or `name:type:status|status` (the statuses it accepts). Types: epic, quest, feedback, pullRequest, member, useCase, persona, requirement, folio, error, release, choice, room. A `choice` lists its options instead, `name:choice:a|b` (at least two slugs), read as `{{name.value}}`; a triggered run takes the first. An option ending in `!` (`mode:choice:dry-run|real!`) needs a confirmation at each run, never the first one. A `room` arg posts a succeeded run's reply into that room (or `personal` for a private session of the starter's kept for this prompt). Custom prompts only.",
  );

const set = z
  .array(z.text({ maxLength: 160 }))
  .max(8)
  .describe(
    "A value per arg, each `arg=reference`: `quest=#Q12`, `epic=E3`, `feedback=P40`, a release's tag (`release=1.2.0`), a pull request's number, a member's id, or a room name / `personal`. A member arg left out is the caller.",
  );

export const promptNameParamsSchema = projectParamsSchema.extend({ name });

export const promptCreateParamsSchema = projectParamsSchema.extend({
  name,
  text: z
    .string()
    .min(1)
    .max(131_072)
    .describe(
      "The words, with `{{arg.field}}`, `{{project}}`, `{{slug}}` and `{{projectUrl}}` placeholders.",
    ),
  title: z.text({ maxLength: 120 }).optional(),
  description: z.string().max(2000).optional(),
  args: args.optional(),
  source: z
    .enum(PROMPT_SOURCES)
    .describe(
      "The code its runs find: none, read (the repository, read-only) or write (a worktree on a branch). Set on the prompt, never at a run.",
    )
    .optional(),
  ref: z
    .text({ maxLength: 200 })
    .describe("The branch, tag or commit its code is at.")
    .optional(),
  concurrency: z
    .enum(PROMPT_CONCURRENCIES)
    .describe(
      "A second run while one with the same args runs: queue (it waits, as one run, and starts when the running one ends; the default) or unique (it is refused). Custom prompts only.",
    )
    .optional(),
  settle_seconds: z
    .integer()
    .min(0)
    .max(3600)
    .describe(
      "How long a triggered run whose event fills no item waits after a burst's first event, so the burst lands in one run, in seconds; 0 starts it at once. The window does not restart with later events.",
    )
    .optional(),
  timeout_seconds: z
    .integer()
    .min(0)
    .max(AGENT_JOB_MAX_TIMEOUT_SECONDS)
    .describe(
      `A run's time in seconds, ${AGENT_JOB_MIN_TIMEOUT_SECONDS} to ${AGENT_JOB_MAX_TIMEOUT_SECONDS}; on prompt_update, 0 returns to the default (4 hours, or 12 for work-epic and work-loose-quests).`,
    )
    .optional(),
  idle_seconds: z
    .integer()
    .min(0)
    .max(AGENT_JOB_MAX_TIMEOUT_SECONDS)
    .describe(
      `A run's idle window in seconds, ${AGENT_JOB_MIN_IDLE_SECONDS} or more: an agent that writes nothing for that long is poked once, then killed as timed out when as long again (10 minutes at most) brings still nothing. Raise it for a prompt that runs something long and quiet on purpose. On prompt_update, 0 returns to the default (${AGENT_JOB_DEFAULT_IDLE_SECONDS / 60} minutes).`,
    )
    .optional(),
  pipeline: z
    .text({ maxLength: 64 })
    .describe(
      "The Lore CI pipeline its runs may start with ci_dispatch, by slug, on the default branch: its args fill the pipeline's inputs of the same name. A run then needs ci:run, and the source cannot be write. Custom prompts only; on prompt_update, empty clears it.",
    )
    .optional(),
  chat_skill: z
    .boolean()
    .describe(
      "Include this prompt as a skill in chat sessions (true by default; set false to hide it from chat).",
    )
    .optional(),
});

export const promptUpdateParamsSchema = promptCreateParamsSchema
  .partial()
  .extend({
    name,
    project: projectParamsSchema.shape.project,
    project_name: projectParamsSchema.shape.project_name,
    host: z
      .text({ maxLength: 64 })
      .describe("The Agent host its runs use, by slug.")
      .optional(),
    agentAccount: z
      .text({ maxLength: 64 })
      .describe(
        "The agent account its runs use, by name (account_list); empty clears it, absent the project's default. The account decides the agent CLI. Mutually exclusive with agent.",
      )
      .optional(),
    agent: z
      .text({ maxLength: 32 })
      .describe(
        "Explicit host-login agent id (e.g. antigravity, codex, claude): runs on the host's own sign-in with no project agent account; empty clears it. Mutually exclusive with agentAccount.",
      )
      .optional(),
    model: z.text({ maxLength: 96 }).optional(),
    enabled: z
      .boolean()
      .describe("Off, its trigger stops; a run by hand still works.")
      .optional(),
    on: z
      .text({ maxLength: 1024 })
      .describe(
        "Its trigger in one word: manual, event:<key>[,<key>] (event_catalog lists them), hourly, 6h, daily@<h>, weekly@<day>@<h>, or an event part and a schedule part joined by a comma. Hours are UTC.",
      )
      .optional(),
    check: z
      .array(z.enum(PROMPT_CHECKS))
      .max(4)
      .describe(
        "Run a triggered run only when one of these has something to do.",
      )
      .optional(),
    set: set.optional(),
    max_per_hour: z.integer().min(1).max(60).optional(),
    max_per_day: z.integer().min(1).max(1000).optional(),
    pins: z
      .array(z.text({ maxLength: 32 }))
      .max(16)
      .describe(
        "The pages it is pinned to, replacing the list: quests, quest, epics, epic, feedback, feedback-item, releases, release, errors, error; with Build on, dependencies; with Plan's Requirements option on, requirements, requirement, use-cases, use-case, persona.",
      )
      .optional(),
    chat_agent: z
      .text({ maxLength: 40 })
      .describe(
        "The chat agent handle that posts this prompt's reply into a room arg; empty clears it back to lore.",
      )
      .optional(),
    rules: z
      .text({ maxLength: 32 })
      .describe(
        "The folio holding the project's own rules for it, by reference (#F12): its text joins every run and copy, which are refused while it cannot be read. Needs folio:read; empty clears it.",
      )
      .optional(),
  });

export const promptDuplicateParamsSchema = projectParamsSchema.extend({
  name,
  new_name: z.text({ maxLength: 64 }).describe("The copy's name."),
  title: z.text({ maxLength: 120 }).optional(),
});

export const promptRenderParamsSchema = projectParamsSchema.extend({
  name,
  set: set.optional(),
});

export const promptRunParamsSchema = projectParamsSchema.extend({
  name,
  set: set.optional(),
  host: z
    .text({ maxLength: 64 })
    .describe(
      "The Agent host, by slug; agent_hosts lists them. Absent, the prompt's own, else Auto: the run waits for the first free machine that fits it. `*` is Auto over the prompt's own machine.",
    )
    .optional(),
  agentAccount: z
    .text({ maxLength: 64 })
    .describe(
      "The agent account, by name (account_list); absent, the prompt's or the project's default. It decides the agent CLI. Mutually exclusive with agent.",
    )
    .optional(),
  agent: z
    .text({ maxLength: 32 })
    .describe(
      "Explicit host-login agent id (e.g. antigravity, codex, claude): runs on the host's own sign-in with no project agent account. Mutually exclusive with agentAccount.",
    )
    .optional(),
  model: z
    .text({ maxLength: 96 })
    .describe("The model; absent, the CLI's default.")
    .optional(),
  continue: z
    .uuid()
    .describe(
      "A run of this prompt that failed, timed out or was cancelled: the new run continues it on its host, in its workspace and on its branch, with the work it left, and resumes its agent session. Its args stand when set is absent.",
    )
    .optional(),
  confirm: z
    .boolean()
    .describe(
      "Confirms an option that needs it (`mode=real`): a run taking one without it is refused. Pass it only when the person asked for that very option.",
    )
    .optional(),
});

export const promptListResultSchema = z.object({
  items: z.array(promptResourceSchema),
});

export const promptRenderResultSchema = z.object({ text: z.string() });

export const promptRunResultSchema = z.object({
  jobId: z.uuid().optional(),
  queuedBehind: z.uuid().optional(),
  url: z
    .string()
    .optional()
    .describe(
      "The run's page in Lore, or the page of the running job it waits behind.",
    ),
  machine: z
    .string()
    .optional()
    .describe("The machine that has the job, by slug."),
  waits: z
    .string()
    .optional()
    .describe("Why the job still waits for a machine, when none has it yet."),
  skipped: z.array(z.integer()),
});
