import { type Infer, z } from "alepha";

import { traceRunSchema } from "./traceRunSchema.ts";

/**
 * The typed card payload of one tool step of an agent job (#E245, #Q5774):
 * what a job session's card renders (a diff, a command, a test run, a
 * checklist, a Lore item, a commit), computed on the server when the step's
 * call and result are parsed (`TraceStepCards.build`), kept on
 * `chat_messages.agentRun.tools[].card` and streamed live.
 *
 * ⚠️ Encoded as a **tagged object** (`type` and the fields of every variant,
 * all optional) rather than a `z.discriminatedUnion`: it lives inside the
 * `agentRun` JSON column, which the ORM's model builder walks as plain
 * objects. The variants are the TypeScript union `TraceStepCard`, which
 * `TraceStepCards` builds and the job view reads; each variant is bounded
 * there (`TRACE_CARD_*` caps), and the message carries a 64 KB budget for
 * all its cards (`TraceStepCards.applyBudget`).
 *
 * Variants:
 * - `edit` (Edit, MultiEdit, Write): `path`, `created` / `rewritten`,
 *   `hunks` (old and new text per edit), `added` / `removed` line counts,
 *   `edits`, `truncated` when the text was cut.
 * - `shell` (Bash): `command`, `exitCode` (absent when unknown),
 *   `outputTail` (last 8 lines), `outputLines`.
 * - `tests` (a Bash call that ran a test runner whose output parsed): the
 *   shell fields and `passed`, `failed`, `skipped`, `files`,
 *   `filesFailed`, `failures` (`TestOutputParsers`).
 * - `git` (a Bash call that ran `git commit` / `git push`): the shell fields
 *   and `commits`, `branch`, `remote`, `remoteRef`, `pushed`.
 * - `todo` (TodoWrite, or one call of the `TaskCreate` / `TaskUpdate`
 *   family): `todos` (the full list) or `task` (one change).
 * - `lore` (a write of Lore's own MCP tools on quests, folios, epics):
 *   `tool`, `entity`, `project`, `number`, `title`, `status`, `tags`, `objective`,
 *   `objectivesDone` / `objectivesTotal`, `created`, what the call wrote
 *   (`area`, `priority`, `size`, `excerpt`, `objectives`, `changes`),
 *   `error` when refused, and `writing` while the agent writes the call.
 */
export const traceStepCardSchema = z.object({
  type: z.enum(["edit", "shell", "tests", "git", "todo", "lore"]),
  // edit
  path: z.text({ maxLength: 1000 }).optional(),
  created: z.boolean().optional(),
  rewritten: z.boolean().optional(),
  hunks: z
    .array(
      z.object({
        old: z.text({ size: "rich" }),
        new: z.text({ size: "rich" }),
      }),
    )
    .optional(),
  added: z.integer().min(0).optional(),
  removed: z.integer().min(0).optional(),
  edits: z.integer().min(0).optional(),
  truncated: z.boolean().optional(),
  // shell, tests, git
  command: z.text({ maxLength: 2048 }).optional(),
  exitCode: z.integer().optional(),
  outputTail: z.array(z.text({ maxLength: 400 })).optional(),
  outputLines: z.integer().min(0).optional(),
  run: traceRunSchema.optional(),
  // tests
  passed: z.integer().min(0).optional(),
  failed: z.integer().min(0).optional(),
  skipped: z.integer().min(0).optional(),
  files: z.integer().min(0).optional(),
  filesFailed: z.integer().min(0).optional(),
  failures: z
    .array(
      z.object({
        name: z.text({ maxLength: 500 }),
        file: z.text({ maxLength: 500 }).optional(),
        line: z.integer().min(0).optional(),
        project: z.text({ maxLength: 100 }).optional(),
        message: z.text({ maxLength: 600 }).optional(),
      }),
    )
    .optional(),
  // git
  commits: z
    .array(
      z.object({
        sha: z.text({ maxLength: 40 }).optional(),
        message: z.text({ maxLength: 500 }).optional(),
      }),
    )
    .optional(),
  branch: z.text({ maxLength: 200 }).optional(),
  remote: z.text({ maxLength: 500 }).optional(),
  remoteRef: z.text({ maxLength: 200 }).optional(),
  pushed: z.boolean().optional(),
  // todo
  todos: z
    .array(
      z.object({
        content: z.text({ maxLength: 500 }),
        status: z.text({ maxLength: 20 }),
        activeForm: z.text({ maxLength: 500 }).optional(),
      }),
    )
    .optional(),
  task: z
    .object({
      id: z.text({ maxLength: 64 }).optional(),
      content: z.text({ maxLength: 500 }).optional(),
      activeForm: z.text({ maxLength: 500 }).optional(),
      status: z.text({ maxLength: 20 }).optional(),
    })
    .optional(),
  // lore
  tool: z.text({ maxLength: 100 }).optional(),
  entity: z.enum(["quest", "folio", "epic"]).optional(),
  project: z.integer().optional(),
  number: z.integer().optional(),
  title: z.text({ maxLength: 500 }).optional(),
  status: z.text({ maxLength: 40 }).optional(),
  tags: z.array(z.text({ maxLength: 60 })).optional(),
  objective: z
    .object({
      id: z.integer(),
      title: z.text({ maxLength: 500 }).optional(),
      completed: z.boolean(),
    })
    .optional(),
  objectivesDone: z.integer().min(0).optional(),
  objectivesTotal: z.integer().min(0).optional(),
  area: z.text({ maxLength: 100 }).optional(),
  priority: z.text({ maxLength: 20 }).optional(),
  size: z.integer().optional(),
  excerpt: z.text({ maxLength: 500 }).optional(),
  objectives: z.array(z.text({ maxLength: 300 })).optional(),
  changes: z
    .array(
      z.object({
        field: z.text({ maxLength: 40 }),
        from: z.text({ maxLength: 200 }).optional(),
        to: z.text({ maxLength: 200 }).optional(),
        added: z.integer().min(0).optional(),
        removed: z.integer().min(0).optional(),
      }),
    )
    .optional(),
  error: z.text({ maxLength: 400 }).optional(),
  writing: z
    .object({
      at: z.enum(["title", "text", "objectives", "fields"]),
      tail: z.text({ maxLength: 1200 }).optional(),
      length: z.integer().min(0).optional(),
    })
    .optional(),
});

export type TraceStepCardRecord = Infer<typeof traceStepCardSchema>;
