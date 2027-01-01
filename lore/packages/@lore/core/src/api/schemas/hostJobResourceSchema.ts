import { type Infer, z } from "alepha";

import {
  agentJobOverrunSchema,
  agentJobPaceSchema,
} from "./agentJobPaceSchema.ts";
import { agentJobStepsSchema } from "./agentJobStepsSchema.ts";
import { hostJobInputSchema } from "./hostJobInputSchema.ts";
import { hostJobPokeSchema } from "./hostJobPokeSchema.ts";
import { hostJobUsualSchema } from "./hostJobUsualSchema.ts";
import { HOST_JOB_KINDS, HOST_JOB_STATUSES } from "./hostJobValues.ts";
import { promptJobArgSchema } from "./promptJobArgSchema.ts";
import { promptJobCauseSchema } from "./promptJobCauseSchema.ts";

/**
 * A host job as its page and its list show it (#Q3984). The input is shown
 * whole, prompt included, for a member to see what the agent was asked;
 * the key's scope is shown, the key itself exists nowhere to show.
 */
export const hostJobResourceSchema = z.object({
  id: z.uuid(),
  projectId: z.integer(),
  /** The machine that ran it (#Q4968). */
  machineId: z.uuid().optional(),
  machineSlug: z.string().optional(),
  /**
   * Started with no machine (#E274): while `machineId` is absent it waits
   * in its project's shared queue for the first fitting machine with a free
   * slot, and it goes back there when that machine answers busy or goes
   * offline before picking it up.
   */
  shared: z.boolean().optional(),
  /**
   * Why a job of the shared queue still waits, read when asked: every
   * fitting machine full, offline or upgrading, or its workspace held; or
   * why a write job waits for a machine kept for an exclusive CI job
   * (#Q6816).
   * Only on `getJob`.
   */
  waitReason: z.string().optional(),
  kind: z.enum(HOST_JOB_KINDS),
  status: z.enum(HOST_JOB_STATUSES),
  input: hostJobInputSchema,
  startedBy: z.uuid().optional(),
  startedByName: z.string().optional(),
  startedByJobId: z.uuid().optional(),
  subjectType: z.string().optional(),
  subjectId: z.string().optional(),
  commandId: z.uuid().optional(),
  /**
   * Sent to its machine, which has not picked it up (#Q6536): an offline
   * machine, most often. Its `status` already reads `running`, and it can
   * still be cancelled at once or moved, as a queued one.
   */
  awaitsMachine: z.boolean().optional(),
  queuedAt: z.string(),
  startedAt: z.string().optional(),
  endedAt: z.string().optional(),
  /**
   * When the last line of its log arrived (#Q4718), either stream: a
   * running job silent for long is stuck, whatever its steps say.
   */
  lastEventAt: z.string().optional(),
  /**
   * How long its machine lets a running agent job write nothing (#Q6544):
   * `seconds` before it pokes it, `windowSeconds` more before it stops it.
   * Only on `getJob`.
   */
  idle: z
    .object({
      seconds: z.integer(),
      windowSeconds: z.integer(),
      pokedAt: z.string().optional(),
    })
    .optional(),
  reason: z.string().optional(),
  /** `memory` for a job killed at the runners' memory cap (#Q5280). */
  killedBy: z.enum(["memory"]).optional(),
  exitCode: z.integer().optional(),
  commit: z.string().optional(),
  warning: z.string().optional(),
  logBytes: z.integer().optional(),
  logTruncated: z.boolean().optional(),
  /**
   * The prompt a run ran, its args and its cause (#Q4275), and the agent's
   * final reply with whether Bay cut it.
   */
  prompt: z.string().optional(),
  args: z.array(promptJobArgSchema).optional(),
  cause: promptJobCauseSchema.optional(),
  result: z.string().optional(),
  resultTruncated: z.boolean().optional(),
  /**
   * The model that ran (#Q4304): the one the run named, or, when it named
   * none, the one the agent CLI reported at its start. Answered by one job's
   * read once the job has ended, never by a list.
   */
  model: z.string().optional(),
  /**
   * What the run cost, as its agent CLI said at its end (#Q4293): stored
   * from Bay's terminal ack. Absent for an older Bay and older jobs, whose
   * page reads them from the log instead.
   */
  turns: z.integer().optional(),
  inputTokens: z.integer().optional(),
  outputTokens: z.integer().optional(),
  costUsd: z.number().optional(),
  /**
   * Whether a member can poke the job now (#Q4456): a running agent job
   * whose agent and Bay read messages while it runs. With `pokes`, what was
   * sent so far. Answered by one job's read, never by a list.
   */
  pokeable: z.boolean().optional(),
  pokes: z.array(hostJobPokeSchema).optional(),
  /**
   * The job's steps (#Q4433): the quests its key accepted, done of total,
   * read from the quests while it runs and fixed at its end. Absent for a
   * job that accepted no quest (a triage, a review).
   */
  steps: agentJobStepsSchema.optional(),
  /**
   * What a running job's own pace says of the steps it has left (#Q4436):
   * the range in minutes once 2 steps are done, and whether they may not
   * fit before its timeout. Absent before that, and once it ended.
   */
  pace: agentJobPaceSchema.optional(),
  /**
   * A running job whose steps are all done and that still runs an hour or
   * more after the last one (#Q4910): when that step was, and how long ago.
   * Lore pokes such a job once.
   */
  overrun: agentJobOverrunSchema.optional(),
  /**
   * How long the job's prompt usually takes (#Q4435): for a running job
   * with no steps whose prompt text has 5 succeeded runs or more. Answered
   * by one job's read, never by a list.
   */
  usual: hostJobUsualSchema.optional(),
  /**
   * Linked `Job` Agent Session room id (`chat_rooms.id`, #E236, #Q5597),
   * present for session-backed prompt and free-text agent runs so UI links
   * open `/<project>/sessions/:sessionRoomId`.
   */
  sessionRoomId: z.uuid().optional(),
  /**
   * The job's session waits on a person (#E245, #Q5764): the job asked a
   * question through `ask` and its run ended waiting for the answer.
   */
  waiting: z.boolean().optional(),
  /**
   * The job this ended one's session went on in (#Q6825): Lore continues a
   * job cut by a context limit, a lost machine or an account out of credit,
   * and an answered question, in a new one. Only on `getJob`, and absent
   * when this job is its session's latest.
   */
  latestJobId: z
    .uuid()
    .optional()
    .describe(
      "The job that continues this ended one, in the same session: read it instead.",
    ),
  /**
   * Linked Lore CI run target for `kind: "ci"` jobs (#E236, #Q5600), so
   * `/jobs/:jobId` redirects and job links open `Code > CI > Run`.
   */
  ciRunTarget: z
    .object({
      runId: z.uuid(),
    })
    .optional(),
});

export type HostJobResource = Infer<typeof hostJobResourceSchema>;
