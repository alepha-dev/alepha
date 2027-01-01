import { type Infer, z } from "alepha";

import { AGENT_JOB_PROMPT_MAX_CHARS } from "./promptValues.ts";

/**
 * What a host job runs, as stored on its row (#Q3984, light since #Q4222):
 * Lore's half of Bay's `jobSpec`, without the credential. The job key is
 * minted when the machine pulls the spec, so no row ever holds it; `key`
 * here is only its pins.
 *
 * Bounded like Bay bounds it, so a spec Lore would build is never one Bay
 * refuses for its size. Bay validates every field again and builds the
 * command line from its adapter for the agent.
 */
/**
 * The code an agent job finds when it starts (#E173), prepared by Bay before
 * the agent runs, so the agent never clones or fetches:
 *
 * - `none`: an empty workspace, for a project with no GitHub repository or a
 *   prompt that needs none;
 * - `read`: the repository at `ref`, checked out read-only at `./src`;
 * - `write`: a git worktree on `branch`, continued from the remote when it
 *   exists, made from `ref` otherwise.
 *
 * `ref` is a branch, a tag, a commit or `pull/<n>/head`, the default branch
 * when absent. The repository is not stored: the spec takes the project's
 * when the host pulls it. Bounded like Bay bounds it.
 */
export const hostJobSourceSchema = z.object({
  mode: z.enum(["none", "read", "write"]),
  ref: z
    .string()
    .regex(/^[A-Za-z0-9_][A-Za-z0-9._/-]{0,199}$/)
    .optional(),
  branch: z
    .string()
    .regex(/^[A-Za-z0-9_][A-Za-z0-9._/-]{0,199}$/)
    .optional(),
  /**
   * A write job continuing one that ended unfinished (#Q4340): Bay runs it
   * in the worktree that job kept on `branch`, its uncommitted changes
   * included, instead of refusing it. Sent on a continued run only, since a
   * Bay before it refuses the field.
   */
  resume: z.boolean().optional(),
  /**
   * A write job whose workspace's content is always rebuilt (Lore's landing
   * run, #Q5748): Bay empties a kept worktree it cannot resume, in a
   * detached HEAD or on another branch, instead of refusing the job. Sent
   * only to a Bay that takes it (`>= 1.4.0`), since an older one refuses
   * the field.
   */
  disposable: z.boolean().optional(),
});

export type HostJobSource = Infer<typeof hostJobSourceSchema>;

export const hostJobInputSchema = z.object({
  /**
   * The agent account the job signs its agent CLI in with (#Q4636): its id,
   * and its name kept so a deleted account still reads on old jobs. Absent
   * on a job of a host that does not announce agent accounts, which signs
   * in with the host's own login.
   */
  agentAccount: z.object({ id: z.uuid(), name: z.string().max(64) }).optional(),
  agent: z
    .string()
    .regex(/^[a-z0-9][a-z0-9_-]{0,31}$/)
    .optional(),
  /**
   * True when the job explicitly chose the host's own sign-in for its agent
   * (`<Agent> (host)` / `--agent <id>`, #E201): Lore's record only, never
   * sent to Bay.
   */
  hostLogin: z.boolean().optional(),
  model: z
    .string()
    .regex(/^[a-z0-9][a-z0-9.-]{0,79}(?:\[1m\])?$/)
    .optional(),
  workspace: z
    .string()
    .regex(/^[a-z0-9][a-z0-9_-]{0,62}$/)
    .optional(),
  prompt: z.string().max(AGENT_JOB_PROMPT_MAX_CHARS).optional(),
  /** Absent is `none`: a job queued before sources (#E173). */
  source: hostJobSourceSchema.optional(),
  /**
   * The lane the job runs in (#Q4586, #Q4892), set by Lore from what the job
   * does: `write` for a prompt that changes code, `read` for one that does
   * not, and `chat` for a persistent chat session. Absent, the source decides.
   */
  lane: z.enum(["read", "write", "chat"]).optional(),
  /**
   * The GitHub credential the job ran with (#Q4365), set when its host
   * pulled the spec: `app`, an installation token of the instance's App for
   * the project's repository, or `host`, the jobs user's own gh login.
   * Lore's record only: never sent to Bay.
   */
  credential: z.enum(["app", "host"]).optional(),
  /**
   * `json` for a bot's turn (#Q4250): its answer is read from the
   * CLI's one JSON result when the job ends.
   */
  output: z.enum(["json"]).optional(),
  /**
   * The conversation the turn starts, or resumes once a job that used it
   * ended done (#Q4250).
   */
  session: z
    .object({ id: z.uuid(), resume: z.boolean().optional() })
    .optional(),
  timeoutSeconds: z.integer().min(10).max(43_200),
  /**
   * A CI job that takes every write slot of its machine (#Q6816). Lore's
   * record only: the spec its machine pulls is built from the pipeline.
   */
  exclusive: z.boolean().optional(),
  /**
   * Its idle window (#Q4718), from its prompt: how long the agent may write
   * nothing before Bay pokes it, then kills it. Absent, Bay's default
   * (20 min). Sent only to a host whose Bay announces `idleGuard`.
   */
  idleSeconds: z.integer().min(60).max(43_200).optional(),
  /**
   * What the run is about, for the title of its session (#Q5887): its
   * prompt's title, and how many items a run with no args was given.
   * Lore's record only: never sent to Bay. Absent on an older job.
   */
  about: z
    .object({
      title: z.string().max(120).optional(),
      feedback: z.integer().min(0).optional(),
      errors: z.integer().min(0).optional(),
    })
    .optional(),
  key: z
    .object({
      questId: z.integer().optional(),
      feedbackId: z.integer().optional(),
      feedbackIds: z.array(z.integer()).max(50).optional(),
      epicId: z.integer().optional(),
      errorId: z.integer().optional(),
      chatRoomId: z.uuid().optional(),
      chatSessionId: z.uuid().optional(),
      chatAgentId: z.uuid().optional(),
      allowedTools: z.array(z.text()).optional(),
      pipeline: z
        .object({
          slug: z.string().max(64),
          inputs: z.record(z.string(), z.string()),
          unconfirmed: z.array(z.string()).max(8),
        })
        .optional(),
      rehearsal: z.boolean().optional(),
    })
    .optional(),
});

export type HostJobInputRow = Infer<typeof hostJobInputSchema>;
