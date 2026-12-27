import { type Infer, z } from "alepha";
import { $entity, db } from "alepha/orm";

import { dashboardScopeSchema } from "../schemas/dashboardScopeSchema.ts";
import { projectDashboards } from "./projectDashboards.ts";
import { projects } from "./projects.ts";

/**
 * One tile on one project's board.
 *
 * **Per project, not per user.** The board belongs to the project and every
 * member reads the same one: "look at the dashboard" has to mean something
 * between two people, which a private board about a shared project cannot.
 * Writing it is gated on `project:update`, so the owner and an Admin rank
 * curate it and a Contributor reads it.
 *
 * ## A second table rather than a nullable column on `dashboard_cards`
 *
 * Repointing `dashboard_cards` from `userId` to a nullable `projectId` would
 * be the smaller diff and the wrong one. Home is untouched by this epic and
 * has to keep working while this is built; changing an FK on SQLite is a table
 * rebuild, and `apps/lore/AGENTS.md` is unambiguous about what a `DROP TABLE`
 * does there. And the two boards stop being the same thing the moment the
 * configuration belongs to the project rather than to the reader — one table
 * would leave every query carrying a "which kind of board is this" branch.
 *
 * ## ⚠️ There is no seeding marker, and that is a ruling
 *
 * `dashboard_settings.seededAt` exists on home for one fact: "never opened"
 * and "emptied by hand" are the same zero rows there, and a seeder keyed on
 * zero rows resurrects the defaults every time somebody clears their board.
 * **Nothing seeds a project board** — it opens empty and the reader fills it
 * — so those two states are genuinely one state here and the distinction has
 * no reader. One table, not two. If a seeder is ever added, its marker
 * arrives with it as an additive `CREATE TABLE`.
 */
export const projectDashboardCards = $entity({
  name: "project_dashboard_cards",
  schema: z.object({
    id: db.primaryKey(z.integer()),
    projectId: db.ref(z.integer(), () => projects.cols.id, {
      onDelete: "cascade",
    }),
    /**
     * The dashboard this card sits on (#Q3298).
     *
     * ⚠️ **Null reads as the project's first dashboard, permanently.** The
     * backfill leaves none behind, but the previous Worker can write one in
     * the deploy window, and a project whose dashboards are still implicit
     * writes none at all. Whenever the service creates or resolves the first
     * dashboard for a write, it adopts the project's null cards, so they
     * cannot drift to another dashboard when the first is deleted.
     *
     * Optional INSIDE `db.ref`, so the foreign key is generated: a plain
     * additive `ADD COLUMN ... REFERENCES`, never a rebuild of this table.
     */
    dashboardId: db.ref(
      z.integer().optional(),
      () => projectDashboards.cols.id,
      {
        onDelete: "cascade",
      },
    ),
    /**
     * The metric registry key.
     *
     * Plain text validated against `DashboardMetricCatalog`, deliberately not
     * a DB enum: an enum would make every new metric a migration, and on SQLite a
     * column-constraint change is a table rebuild.
     */
    metric: z.string().min(1).max(64),
    /**
     * The tagged-union scope. See `dashboardScopeSchema`.
     *
     * Inside a project `all` is meaningless and `projects` carries exactly
     * one id — the route's, forced server-side, never taken from the body.
     * What stays genuinely useful is `apps` (a project has several
     * instances) and `epic` / `release`, reserved since epic #E4 and used
     * for the first time here.
     */
    scope: dashboardScopeSchema,
    /**
     * The metric's own filter values, validated against that metric's Zod
     * schema on write **and on read** — a card written before a metric's
     * filters changed must fail loudly or degrade to declared defaults,
     * never resolve against a half-understood config.
     */
    filters: db.default(z.record(z.text(), z.any()), {}),
    /**
     * Grid width in columns.
     *
     * ⚠️ **Shared, because the board is shared.** `dashboard_cards` keeps the
     * same two columns on the row and justifies it by their being
     * per-user-per-card, sharing a lifecycle with the configuration. That
     * justification expires here: these are the only two columns a per-user
     * layer would ever take, and nothing else would move with them. They stay
     * on the row because there is no per-user layer, not because they could
     * not be split from one.
     */
    size: db.default(z.integer().min(1).max(6), 1),
    /**
     * Ordering within the grid, ascending. Ties break on `id`. Shared, for
     * the same reason as {@link size}.
     */
    position: db.default(z.integer().min(0), 0),
    /**
     * Grid height in rows, 1 or 2 (#Q2651). A burn-up or a feed sits beside a
     * column of small numbers at 2.
     *
     * ⚠️ Optional with NO `db.default`, read as 1 when absent: a plain
     * additive `ADD COLUMN`, never a table rebuild (see "Migration safety on
     * SQLite" in `apps/lore/AGENTS.md`).
     */
    height: z.integer().min(1).max(2).optional(),
    /**
     * A heading the card sits under (#Q2651). Consecutive cards carrying the
     * same section render under one heading. Optional, no default, for the
     * same reason as {@link height}.
     */
    section: z.string().max(60).optional(),
    /**
     * When the card's content was last written (#Q5929): a write that sends
     * `filters` or `metric`, even with the same figures, and never a resize,
     * a move or a new section. For a card pinned from a chat, when the bot
     * showed it. Null reads as {@link createdAt}. The server's alone, so it
     * is no part of `filters`, which the caller writes.
     */
    contentAt: z.datetime().optional(),
    /**
     * The chat message and the index of the card a Bot card was copied from,
     * written only by Lore's own pin (#Q5929): what makes its sources
     * verified. Any new content clears both. No foreign key: the tile
     * outlives the message. Never answered: whoever reads the dashboard may
     * not be allowed to know of the room.
     */
    pinnedMessageId: z.uuid().optional(),
    pinnedCardIndex: z.integer().min(0).optional(),
    createdAt: db.createdAt(),
  }),
  indexes: [
    { columns: ["projectId", "position"] },
    { columns: ["dashboardId", "position"] },
  ],
});

export type ProjectDashboardCard = Infer<typeof projectDashboardCards.schema>;
export type ProjectDashboardCardInsert = Infer<
  typeof projectDashboardCards.insertSchema
>;
