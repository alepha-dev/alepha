import { projects } from "@lore/core/schemas";
import { type Infer, z } from "alepha";
import { $entity, db } from "alepha/orm";

import { folioTypeSchema } from "../schemas/folioTypeSchema.ts";
import { folioDirectories } from "./folioDirectories.ts";

export const folios = $entity({
  name: "folios",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    /**
     * Per-project sequential id, 1-based. Used in URLs
     * (`/:projectSlug/folios/:shortId`) and UI display. Allocated by
     * `$sequence(scope=projectId)` on insert. The global UUID `id` remains
     * the canonical PK.
     */
    shortId: z.integer().min(1),
    createdAt: db.createdAt(),
    updatedAt: db.updatedAt(),
    /**
     * Optimistic lock (#Q2549). Bumped by every Repository update, checked
     * by `save()`: an update or revert writes against the version its own
     * request read, and answers 409 when another write landed in between.
     */
    version: db.version(),
    projectId: db.ref(z.integer(), () => projects.cols.id, {
      onDelete: "cascade",
    }),
    title: z.string().min(1).max(200),
    /**
     * `text`, a Markdown note in `content`; `table`: typed columns and rows
     * in `folio_columns` / `folio_rows`, with `content` kept empty (#E144,
     * #Q3511), shown as a grid; or `calendar`: the same columns and rows,
     * shown as a month laid out by a date column (#Q3717); or `file`: one
     * stored file in `folio_blobs`, with `content` kept empty (#Q5961). Set
     * at creation and never changed.
     *
     * One `ADD COLUMN` with a constant default, so every folio that existed
     * reads `text` and `folios` is never rebuilt (it is a cascade child of
     * `projects` and a cascade parent of revisions, attachments and rows).
     */
    type: db.default(folioTypeSchema.meta({ mode: "text" }), "text"),
    /**
     * When `true` the folio's `content` field is a passphrase-encrypted
     * JSON envelope produced client-side by `BrowserCryptoProvider`. The
     * server stores the ciphertext as opaque text — it never sees the
     * passphrase or the plaintext. `searchText` stays empty in that
     * mode (ciphertext is not indexable) and the editor takes a
     * different path to render / save.
     */
    protected: db.default(z.boolean(), false),
    content: db.default(z.string(), ""),
    /**
     * Pin a folio so it sorts to the top of the project's folio list AND
     * (when not protected) has its full content surfaced by
     * `project_context` — the per-project equivalent of AGENTS.md.
     * Per-project (one shared pin set per project, since folios are
     * project-shared since quest #65). Default false.
     */
    pinned: db.default(z.boolean(), false),
    /**
     * Folio directory the folio lives in. `undefined` means "project
     * root". Replaces the old self-FK `parentId` from quest #45 — folios
     * no longer nest under other folios; they sit in directories instead
     * (quest #66 - Folio module). Cascade-delete on directory removal:
     * wiping a directory wipes everything in it, including its folios.
     */
    directoryId: db.ref(z.uuid().optional(), () => folioDirectories.cols.id, {
      onDelete: "cascade",
    }),
    /**
     * When the folio was deleted (#Q3698): a deleted folio is soft-deleted,
     * hidden from every repository read (the ORM filters on it), listed in
     * Folio > Recently deleted, restorable for 30 days, then purged for good.
     * The column was `trashed_at` (#Q3659, the Trash directory): a folio that
     * sat in the Trash when it went became a deleted one, keeping its date.
     */
    deletedAt: db.deletedAt(),
    /**
     * 1-2 sentence agent-readable summary (~200 chars). Filled by MCP tools
     * (`folio_create` / `folio_update`) so `project_context` can return a
     * meaningful index without forcing agents to `folio_get` every entry.
     * Web users may leave it empty — `project_context` then falls back to
     * the title.
     */
    summary: db.default(z.string().max(500), ""),
    /**
     * Lowercased concatenation of `title + " " + summary + " " + content`.
     * Populated on every create/update for cheap `LIKE` search on SQLite and Postgres.
     *
     * Rows last saved while folios still had tags carry those words too,
     * until their next save. Search stays a superset, so they age out.
     */
    searchText: db.default(z.string(), ""),
  }),
  indexes: [
    { columns: ["projectId", "updatedAt"] },
    { columns: ["projectId", "title"] },
    { columns: ["projectId", "shortId"], unique: true },
  ],
});

export type Folio = Infer<typeof folios.schema>;

/**
 * Build the lowercase search blob from a folio's user-editable fields.
 * Keep title/summary/content all in one column so a single `LIKE %q%`
 * works.
 */
export const buildFolioSearchText = (input: {
  title: string;
  summary?: string;
  content?: string;
}): string =>
  [input.title, input.summary ?? "", input.content ?? ""]
    .join(" ")
    .toLowerCase();
