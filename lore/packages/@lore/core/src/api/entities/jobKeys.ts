import { type Infer, z } from "alepha";
import { $entity, db } from "alepha/orm";

import { projects } from "./projects.ts";

/**
 * The pins of a job key (#Q3995): a framework API key minted for one host
 * job, and what bounds it beyond its owner's rank.
 *
 * The key itself is an `api_keys` row (`apiKeyId`, a logical reference):
 * its token is `ak_lorejob_...`, owned by the member who started the job, and
 * it expires after the job's timeout plus a margin. This row says what it
 * may reach:
 *
 * - **one project**, `projectId`: an MCP call resolving any other is refused;
 * - optionally **one quest**, **one feedback item** or **one epic**, by
 *   per-project number, or **one error**, by id: an MCP call naming another
 *   is refused.
 *
 * The key reaches Lore's MCP only, and any tool its owner's rank allows
 * within those pins (#Q4222).
 *
 * A row of `kind: "run"` is a run key's (#Q5852): an `ak_lorerun_...` api
 * key minted beside the job key for a protected CI job or a prompt run,
 * which reaches Lore's API as well, pinned to `projectId` and refused on any
 * route that resolves no project (`RunKeyService`). Absent `kind` is a job
 * key. Every check is server side (`JobKeyService`),
 * never the prompt's. `revokedAt` is set on every terminal job status; the api
 * key is revoked with it.
 */
export const jobKeys = $entity({
  name: "job_keys",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    createdAt: db.createdAt(),
    apiKeyId: z.uuid(),
    jobId: z.uuid(),
    projectId: db.ref(z.integer(), () => projects.cols.id, {
      onDelete: "cascade",
    }),
    userId: z.uuid(),
    questNumber: z.integer().optional(),
    feedbackNumber: z.integer().optional(),
    // The global triage's set of items (#Q4183); a key holds this or
    // `feedbackNumber`, never both.
    feedbackNumbers: z.array(z.integer()).max(50).optional(),
    // An epic review's epic (#Q4214): its `epic_*` tools reach this number
    // only, its creates file under it, its quest writes touch its quests.
    epicNumber: z.integer().optional(),
    // An error investigation's error (#Q4471), by id: the error tools that
    // name one reach this one only.
    errorId: z.integer().optional(),
    // A chat session's scope (#Q4895): pins the key to one room, session
    // and optional project agent, and bounds its allowed MCP tools.
    chatRoomId: z.uuid().optional(),
    chatSessionId: z.uuid().optional(),
    chatAgentId: z.uuid().optional(),
    // The bot its job ran as (#E240), copied from `host_jobs.bot` at mint:
    // every write the key makes knows which bot made it. Nullable with no
    // default, an `ADD COLUMN`.
    bot: z.text({ maxLength: 40 }).optional(),
    allowedTools: z.array(z.text()).optional(),
    // `run` for a run key (#Q5852), absent for a job key. Nullable with no
    // default, an `ADD COLUMN`.
    kind: z.enum(["job", "run"]).meta({ mode: "text" }).optional(),
    expiresAt: z.string(),
    revokedAt: z.string().optional(),
  }),
  indexes: [{ columns: ["apiKeyId"], unique: true }, { columns: ["jobId"] }],
});

export type JobKey = Infer<typeof jobKeys.schema>;
