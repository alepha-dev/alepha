/*
 * Browser-loadable: the Prompts section, the CLI and the server read these,
 * and a web file may not load the entity's service (#E174).
 */

/**
 * The item types a prompt's arg takes (#Q4274). A `member` arg also means
 * "email the run's final reply to this member" (#Q4278). Requirements'
 * use case, persona and requirement, and Remember's folio, came with
 * Requirements' built-ins (#Q4343). A `choice` (#Q4415) is no item: one of
 * the options its `accepts` lists, `bump:choice:minor|patch|major`, read
 * as `{{bump.value}}`; a triggered run takes the first. Ship's `error`
 * (#Q4471) is one error of the inbox, by its id. Plan's `release` (#Q6101)
 * is named by its tag, as everywhere else.
 */
export const PROMPT_ARG_TYPES = [
  "epic",
  "quest",
  "feedback",
  "pullRequest",
  "member",
  "useCase",
  "persona",
  "requirement",
  "folio",
  "error",
  "release",
  "choice",
  "room",
] as const;

export type PromptArgType = (typeof PROMPT_ARG_TYPES)[number];

/**
 * The statuses each item type answers, which an arg's accepted list is
 * checked against when it is saved. A pull request, a member, a persona, a
 * requirement and a folio have none, so their args take no list.
 */
export const PROMPT_ARG_STATUSES: Record<PromptArgType, readonly string[]> = {
  epic: ["draft", "ready", "in_progress", "review", "landing", "completed"],
  quest: [
    "todo",
    "in_progress",
    "on_hold",
    "review",
    "landing",
    "completed",
    "shelved",
  ],
  feedback: ["pending", "accepted", "rejected"],
  pullRequest: [],
  member: [],
  useCase: ["draft", "ready", "validated", "deprecated"],
  persona: [],
  // Computed on read from the runs, never stored: an arg takes any.
  requirement: [],
  folio: [],
  // `forwarded` stands for a `quest:<id>` status.
  error: ["open", "resolved", "forwarded"],
  // Derived from `releasedAt` and `draftAt`: a release has no status column.
  release: ["draft", "open", "published"],
  // A choice's list is its options, not statuses: see `PROMPT_CHOICE_OPTION`.
  choice: [],
  room: [],
};

/**
 * What one option of a `choice` arg is (#Q4415): a slug.
 */
export const PROMPT_CHOICE_OPTION = /^[a-z0-9][a-z0-9-]*$/;

/**
 * The fields an arg's placeholders read, `{{<arg>.<field>}}`, per type.
 */
export const PROMPT_ARG_FIELDS: Record<PromptArgType, readonly string[]> = {
  epic: ["reference", "title", "url", "number", "id"],
  quest: ["reference", "title", "url", "number", "id"],
  feedback: ["reference", "title", "url", "number", "id"],
  pullRequest: ["reference", "title", "url", "number", "id"],
  member: ["name", "id"],
  useCase: [
    "reference",
    "title",
    "url",
    "number",
    "id",
    "steps",
    "criteria",
    "persona",
    "demoAccount",
    "localEnv",
    "signIn",
  ],
  persona: [
    "reference",
    "title",
    "url",
    "number",
    "id",
    "role",
    "useCases",
    "criteria",
    "demoAccount",
    "localEnv",
    "signIn",
    // A test of all its use cases, or the stale ones, and the env block of
    // every persona they are played as (#Q4752).
    "scenarios",
    "staleScenarios",
    "castEnv",
    "castSignIn",
  ],
  requirement: [
    "reference",
    "title",
    "url",
    "number",
    "id",
    "description",
    "verifiedBy",
  ],
  folio: ["reference", "title", "url", "number", "id"],
  // `title` is the error's kind ("Server error"), never its own text.
  error: ["reference", "title", "url", "number", "id"],
  release: ["tag", "title", "url", "number", "id"],
  choice: ["value"],
  room: ["name", "id", "reference"],
};

/**
 * The placeholders every prompt reads, whatever its args: the project's
 * TITLE (what MCP's `project_name` matches), its URL slug, and its address.
 */
export const PROMPT_PROJECT_PLACEHOLDERS = [
  "project",
  "slug",
  "projectUrl",
] as const;

/**
 * Where a run's code comes from (#E173): no repository, read-only at its
 * ref, or a worktree to write in.
 */
export const PROMPT_SOURCES = ["none", "read", "write"] as const;

export type PromptSource = (typeof PROMPT_SOURCES)[number];

/**
 * What a second run of a prompt does while one of the same prompt and arg
 * values is queued or running (#Q4354):
 *
 * - `queue`: it waits, as ONE run, and starts when the running job ends. A
 *   third asked for meanwhile adds nothing: the next run reads the whole
 *   set anyway (triage, loose quests).
 * - `unique`: it is refused, a 409 by hand, a skip recorded on the prompt
 *   from a trigger (work on an epic, a review).
 */
export const PROMPT_CONCURRENCIES = ["queue", "unique"] as const;

export type PromptConcurrency = (typeof PROMPT_CONCURRENCIES)[number];

/**
 * A prompt's name: a slug, unique in its project. The built-ins' names are
 * reserved in every project.
 */
export const PROMPT_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{1,63}$/;

/**
 * The most args a custom prompt declares.
 */
export const PROMPT_MAX_ARGS = 4;

/**
 * How long a rules folio's text may be (#Q6670): a longer one is refused
 * rather than cut, since a run would miss the rules past the cut.
 */
export const PROMPT_RULES_MAX_CHARS = 32_768;

/**
 * How long the final prompt of an agent job may be, its preamble and its
 * rules included.
 */
export const AGENT_JOB_PROMPT_MAX_CHARS = 131_072;

/**
 * The least and the most run time an agent job gets, whatever it asks:
 * the bounds of a prompt's own time (#Q4344) and of every job's clamp.
 * The most is 12 h, Bay's own ceiling for a job (#Q4328): an Agent host on a
 * Bay older than that one refuses a job asking for more than 4 h.
 */
export const AGENT_JOB_MIN_TIMEOUT_SECONDS = 60;
export const AGENT_JOB_MAX_TIMEOUT_SECONDS = 12 * 3600;

/**
 * An agent job's run time (#Q4439): 4 h for every prompt, built-in or
 * custom, when the project set none (#Q4344), and 12 h, the most a job gets,
 * for the two that work a whole set, `work-epic` and `work-loose-quests`.
 * There is no shorter one, and no run plans its own: a job killed while it
 * waited on a check or on the merge queue loses its hour and saves nothing.
 */
export const AGENT_JOB_TIMEOUT_SECONDS = 4 * 3600;
export const AGENT_JOB_LONG_TIMEOUT_SECONDS = AGENT_JOB_MAX_TIMEOUT_SECONDS;

/**
 * An agent job's idle window (#Q4718): how long its agent may write nothing
 * before Bay pokes it, and then, as long again (10 min at most) with still
 * nothing, kills it as timed out. The default is Bay's, 20 min, twice the
 * longest foreground tool call Claude Code allows; a prompt that runs
 * something longer and quieter on purpose raises it. At least a minute, at
 * most a job's whole time.
 */
export const AGENT_JOB_DEFAULT_IDLE_SECONDS = 20 * 60;
export const AGENT_JOB_MIN_IDLE_SECONDS = 60;

/**
 * A prompt's schedule (#Q4277), from a fixed list, on the hour of the hourly
 * job, in UTC: every hour, every six hours (00, 06, 12, 18), once a day at
 * an hour, or once a week on a weekday at an hour.
 */
export const PROMPT_SCHEDULES = ["hourly", "6h", "daily", "weekly"] as const;

export type PromptSchedule = (typeof PROMPT_SCHEDULES)[number];

/**
 * The weekdays a weekly schedule names, `getUTCDay` order: `sun` is 0.
 */
export const PROMPT_WEEKDAYS = [
  "sun",
  "mon",
  "tue",
  "wed",
  "thu",
  "fri",
  "sat",
] as const;

/**
 * What a triggered run checks first (#Q4277): it starts only when one of
 * the listed sources holds something to do, so an idle project spends no
 * tokens. A run by hand ignores it.
 */
export const PROMPT_CHECKS = ["feedback", "errors", "quests", "epics"] as const;

export type PromptCheck = (typeof PROMPT_CHECKS)[number];

/**
 * The tag that keeps a quest from an agent working it alone (#E172): an
 * event never fills a `quest` arg with a quest carrying it.
 */
export const PROMPT_NEEDS_HUMAN_TAG = "needs-human";

/**
 * The line a run ends its reply with when it has nothing to tell (#Q4997):
 * a nightly dependency update that merged nothing, a CVE check that found
 * nothing. Its `member` arg is not emailed and its `room` arg is not posted
 * to; the job and its reply stay on the job's page.
 */
export const PROMPT_QUIET_REPLY = "NOTHING_TO_REPORT";

/**
 * Whether a run's reply is quiet: its last non-empty line is exactly
 * {@link PROMPT_QUIET_REPLY}, so an agent may write what it checked above it.
 */
export const isQuietReply = (reply: string | undefined): boolean =>
  (reply ?? "")
    .split("\n")
    .map((line) => line.trim())
    .findLast(Boolean) === PROMPT_QUIET_REPLY;
