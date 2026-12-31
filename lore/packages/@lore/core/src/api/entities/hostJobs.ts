import { type Infer, z } from "alepha";
import { users } from "alepha/api/users";
import { $entity, db } from "alepha/orm";

import { agentJobStepsSchema } from "../schemas/agentJobStepsSchema.ts";
import { hostJobInputSchema } from "../schemas/hostJobInputSchema.ts";
import { HOST_JOB_KINDS, HOST_JOB_STATUSES } from "../schemas/hostJobValues.ts";
import { promptJobArgSchema } from "../schemas/promptJobArgSchema.ts";
import { promptJobCauseSchema } from "../schemas/promptJobCauseSchema.ts";
import { projects } from "./projects.ts";

/**
 * One run of a one-shot job on a host (#Q3984): an agent job today, CI
 * later. Never `jobs`: the framework's `$job` owns `job_executions`, and
 * Lore has `automation_runs`, `quality_runs` and `use_case_runs`.
 *
 * A job reaches its machine as a `job-run` machine command (`commandId`,
 * #Q4968); the command is the transport and this row is the run. A machine
 * runs a lane's jobs up to its width, the others wait `queued`, first in
 * first out.
 *
 * The live log is `host_job_logs`, appended as Bay's `log` frames arrive;
 * at the end it is written whole to the bucket (`logFileId`) and the rows
 * are dropped.
 *
 * Hangs off `projects` with `cascade`; the machine and the command are
 * soft references, since a job's history outlives both.
 */
export const hostJobs = $entity({
  name: "host_jobs",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    createdAt: db.createdAt(),
    updatedAt: db.updatedAt(),
    projectId: db.ref(z.integer(), () => projects.cols.id, {
      onDelete: "cascade",
    }),
    /**
     * The machine that runs this job (#Q4968). No foreign key: a reference
     * added here would rebuild a table that has a cascading child
     * (`host_job_logs`), which SQLite turns into a wipe. Optional for the rows
     * whose machine was deleted.
     */
    machineId: z.uuid().optional(),
    kind: z.enum(HOST_JOB_KINDS).meta({ mode: "text" }),
    status: db.default(
      z.enum(HOST_JOB_STATUSES).meta({ mode: "text" }),
      "queued",
    ),
    input: hostJobInputSchema,
    startedBy: db.ref(z.uuid().optional(), () => users.cols.id, {
      onDelete: "set null",
    }),
    /**
     * The job whose output started this one: the chain the agent job's
     * guard walks, so an agent's output never starts its own successor.
     * A soft reference, read by id.
     */
    startedByJobId: z.uuid().optional(),
    /**
     * The active `write`-lane job whose slot this child job inherits on the
     * same machine (#Q5505). Soft ref to `host_jobs.id`, never a foreign key.
     */
    parentJobId: z.uuid().optional(),
    /** What the job is about, for its page: `feedback`, `quest`, `host`. */
    subjectType: z.string().max(32).optional(),
    subjectId: z.string().max(64).optional(),
    /**
     * The `job-run` command that carries it to its machine
     * (`machine_commands`), by id: no foreign key, since commands are the
     * transport and the job's history outlives them.
     */
    commandId: z.uuid().optional(),
    queuedAt: z.string(),
    /**
     * When the host said it could not start the job yet (#Q4249): its slots
     * were full or its workspace held. The job is back in the queue, and is
     * dispatched again only once a job of its host ends.
     */
    busyAt: z.string().optional(),
    /**
     * The job was started with no machine and waits in its project's shared
     * queue (#E274): the first fitting machine with a free slot takes it.
     * Kept once a machine took it, so that a busy answer or a machine gone
     * offline before picking it up sends it back to that queue. A member
     * who moves the job names its machine, which clears it. Nullable with
     * no default: an `ADD COLUMN`, never a rebuild of a table with a
     * cascading child.
     */
    shared: z.boolean().optional(),
    /**
     * The machine that answered busy for a shared job (#E274): it is not
     * offered the job again until one of its jobs ends or the sweep clears
     * `busyAt`, or the two would loop. Other machines still are.
     */
    busyOn: z.uuid().optional(),
    startedAt: z.string().optional(),
    endedAt: z.string().optional(),
    /**
     * When the last of its log reached Lore (#Q4718): the time of the
     * stream's last line, either stream, to within
     * `HostJobService.LAST_EVENT_EVERY_MS`. A running job whose last event is
     * long past is silent, whatever its steps say.
     */
    lastEventAt: z.string().optional(),
    /**
     * When its machine poked it for writing nothing (#Q6544), read from the
     * line Bay writes then: once per job, the next silence ends it.
     */
    idlePokedAt: z.string().optional(),
    reason: z.string().max(2000).optional(),
    /**
     * What ended it, beside its reason (#Q5280): `memory` when its machine's
     * kernel killed it over `runners:memoryMax`. From Bay's terminal ack,
     * never read from the reason's text.
     */
    killedBy: z.enum(["memory"]).optional(),
    exitCode: z.integer().optional(),
    /**
     * The commit the job's source resolved (#E173), from Bay's terminal ack:
     * not read from the log, and not in the prompt, which Lore renders
     * before the host resolves the ref.
     */
    commit: z.string().max(40).optional(),
    /**
     * What the host said without failing the job: a write worktree kept with
     * work not pushed (#Q4247), from the terminal ack's warning.
     */
    warning: z.string().max(2000).optional(),
    /**
     * The whole log, both streams, written to the bucket at the end. A
     * logical reference, like `host_commands.resultFileId`.
     */
    logFileId: z.uuid().optional(),
    logBytes: z.integer().min(0).optional(),
    /** Set once a stream reached Bay's per-job cap. */
    logTruncated: z.boolean().optional(),
    /**
     * The prompt a run ran (#Q4275), by name: a built-in has no row and a
     * custom prompt can be deleted, so the history keeps its name. The
     * rendered text stays in `input.prompt`.
     */
    prompt: z.string().max(64).optional(),
    /**
     * A hash of the prompt's text as written (#Q4435, epic #E181): before
     * its args are filled and the preamble put in front, so two runs of the
     * same words share it and an edited prompt starts a new history. The
     * usual duration of a job with no steps is read from the runs sharing
     * it. Absent for a job started outside the prompt runner.
     */
    promptHash: z.string().max(64).optional(),
    /**
     * The built-in bot that ran it (#E240), by handle: `runner`, or the
     * job-mode bot its prompt names (`BuiltinPrompt.bot`), or the
     * interactive bot a chat turn answers as. Null for a job no bot ran (a
     * check, a CI run) and every job before it existed.
     *
     * ⚠️ Nullable with no default: an `ADD COLUMN`, never a rebuild.
     */
    bot: z.text({ maxLength: 40 }).optional(),
    /**
     * Its args as run, and what started it.
     */
    args: z.array(promptJobArgSchema).max(8).optional(),
    cause: promptJobCauseSchema.optional(),
    /**
     * The agent's final reply, from Bay's terminal ack (#Q4288), and whether
     * Bay cut it. Absent from a host whose Bay returns none.
     */
    result: z.string().max(32_768).optional(),
    resultTruncated: z.boolean().optional(),
    /**
     * What the run cost, as its agent CLI said at its end and Bay sent with
     * the job's end (#Q4293): turns, tokens in (the cache's included) and
     * out, dollars. Null for an older Bay, a run with no final line, and
     * every job before them.
     */
    turns: z.integer().optional(),
    inputTokens: z.integer().optional(),
    outputTokens: z.integer().optional(),
    /**
     * How much of `inputTokens` was the cache's reads and writes (#Q5135),
     * when Bay said: `inputTokens` keeps counting them, so older rows and
     * the job page stay right. Null for an older Bay: cache unknown.
     */
    cacheReadTokens: z.integer().optional(),
    cacheWriteTokens: z.integer().optional(),
    costUsd: z.number().optional(),
    /**
     * The model an ended agent job's log says it ran on (#Q5901), for a job
     * whose input named none: recorded once, at its end or, for a job that
     * ended before this column, at its first read. Empty when the log names
     * none, so nothing looks for it again; null when nobody looked yet.
     */
    model: z.string().max(200).optional(),
    /**
     * The steps the job ended with (#Q4433, epic #E181), written once by
     * `HostJobService.end` and read in place of the live count from then
     * on: another job taking over a quest this one handed back no longer
     * moves it. Absent for a job with no steps, and for one that ended
     * before the snapshot existed, whose steps are read live.
     */
    steps: agentJobStepsSchema.optional(),
  }),
  indexes: [
    // How long a prompt usually takes (#Q4435): its last succeeded runs.
    {
      columns: ["projectId", "prompt", "promptHash", "status", "endedAt"],
    },
    // The dispatcher: the oldest queued job of a machine, and its running
    // ones.
    { columns: ["machineId", "status", "queuedAt"] },
    // The machine's job list, newest first, whatever the status (#Q4524).
    { columns: ["machineId", "queuedAt"] },
    // The project's job list, newest first.
    { columns: ["projectId", "queuedAt"] },
    { columns: ["commandId"] },
    // A subject's jobs (#Q4471): the one still going, and the newest.
    { columns: ["projectId", "subjectType", "subjectId"] },
    // A prompt's runs (#Q4275): its single flight per arg value.
    { columns: ["projectId", "prompt", "status"] },
  ],
});

export type HostJob = Infer<typeof hostJobs.schema>;
