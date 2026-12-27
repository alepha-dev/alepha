import { projects } from "@lore/core/schemas";
import { type Infer, z } from "alepha";
import { users } from "alepha/api/users";
import { $entity, db } from "alepha/orm";

/**
 * A project's own bot (#E170, #Q4196): a persona with a playbook,
 * answered by the same engine as `@lore`, with the mentioner's rights.
 *
 * ⚠️ Deleting one is a soft delete: `deletedAt` set and `handle` cleared, so
 * the handle is free again while the row stays, and the answers it gave
 * still render with its name and sprite. Two deleted agents
 * of a project both have a null handle, and nulls are distinct in a unique
 * index on SQLite and Postgres alike: no partial index is needed.
 *
 * **A row configuring a built-in** (`builtin` set, #E240), like a
 * `prompts` row configuring a built-in prompt: its handle is the
 * built-in's (`lore`, `runner`, ...), created by the first edit of that
 * built-in and hard-deleted by "Reset to defaults". It holds only what the
 * project changed (host, account, model, source, playbook, tools); an empty
 * `prePrompt` or no `tools` keeps the registry's default. It is never a
 * project bot: every read of the project's own bots skips it.
 */
export const bots = $entity({
  name: "bots",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    createdAt: db.createdAt(),
    updatedAt: db.updatedAt(),
    projectId: db.ref(z.integer(), () => projects.cols.id, {
      onDelete: "cascade",
    }),
    /**
     * What a message mentions, `jarvis`. Null once deleted.
     */
    handle: z.text({ maxLength: 32 }).optional(),
    /**
     * The display name, "Jarvis".
     */
    name: z.text({ minLength: 1, maxLength: 60 }),
    /**
     * The gallery sprite it is drawn with (#Q5811), a name of
     * `BotSprites.GALLERY`. Set on create (picked, or hashed from the
     * handle); a built-in's row leaves it unread, the registry names the
     * built-in's own. Nullable with no default: plain `ADD COLUMN`.
     */
    sprite: z.text({ maxLength: 32 }).optional(),
    /**
     * The persona and its playbook, Markdown, appended after the base
     * system prompt of every run.
     */
    prePrompt: z.text({ size: "rich" }),
    /**
     * A model id, or none for the account agent's default.
     */
    model: z.text({ maxLength: 120 }).optional(),
    /**
     * The machine this agent runs on (#E202, #Q4891; a machine id since
     * #Q4968). Absent means the project's default machine. No foreign key:
     * plain `ADD COLUMN`, never a table rebuild on SQLite.
     */
    hostId: z.uuid().optional(),
    /**
     * The agent account this agent signs its CLI in with (#E202, #Q4891).
     * Absent means the project's default agent account. Mutually exclusive
     * with `agent`. No foreign key.
     */
    agentAccountId: z.uuid().optional(),
    /**
     * A host-signed-in agent CLI (`antigravity`, `claude`, `copilot`) used
     * without a project agent account (#E223, #Q5418). Mutually exclusive with
     * `agentAccountId`. Nullable with no default: plain `ADD COLUMN`.
     */
    agent: z.text({ maxLength: 32 }).optional(),
    /**
     * Whether the agent sees the project's repository read-only at `./src`
     * (`read`) or works without source code (`none`) (#E202, #Q4891). Never
     * `write`. Legacy null rows resolve by the default rule (`read` when the
     * project has a git remote, else `none`).
     */
    source: z.enum(["read", "none"]).meta({ mode: "text" }).optional(),
    /**
     * The tools it declares, by name (#Q4430): a run offers these and no
     * other, among those the mentioner may be offered. None means every
     * tool the mentioner may be offered.
     *
     * ⚠️ Nullable with no default on purpose: adding it is an `ADD COLUMN`,
     * never a rebuild of a table that has children.
     */
    tools: z.array(z.text({ maxLength: 100 })).optional(),
    /**
     * The folio it remembers in (#Q4612), in the project's `agents`
     * directory: read into every run, rewritten by its `memory_update`.
     * Folios are Remember's, so no foreign key: a folio deleted since reads
     * as no memory, and the next run creates another. Deleting the agent
     * leaves the folio. A built-in's is in `bot_memories`, never here.
     *
     * ⚠️ Nullable with no default, as `tools`: an `ADD COLUMN`.
     */
    memoryFolioId: z.uuid().optional(),
    createdBy: db.ref(z.uuid().optional(), () => users.cols.id, {
      onDelete: "set null",
    }),
    deletedAt: db.deletedAt(),
    /**
     * Set on a row overriding the built-in bot of the same handle (#E240).
     */
    builtin: db.default(z.boolean(), false),
  }),
  indexes: [{ columns: ["projectId", "handle"], unique: true }],
});

export type Bot = Infer<typeof bots.schema>;
