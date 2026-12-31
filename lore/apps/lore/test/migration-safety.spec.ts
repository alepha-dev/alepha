import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { LoreCoreApi } from "@lore/core/api";
import { projects, users } from "@lore/core/schemas";
import { LorePlanApi } from "@lore/plan/api";
import { LoreRememberApi } from "@lore/remember/api";
import { LoreShipApi } from "@lore/ship/api";
import {
  projectErrors,
  sigilErrorGroups,
  sigils,
  sigilSessions,
  sigilVisits,
} from "@lore/ship/schemas";
import { Alepha } from "alepha";
import { organizations } from "alepha/api/organizations";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import {
  $repository,
  AlephaOrm,
  getAttr,
  hasAttr,
  PG_REF,
  type PgRefOptions,
  RepositoryProvider,
} from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { describe, it } from "vitest";

import { bootLore } from "./fixtures/bootLore.ts";

/**
 * Both migration folders (#Q3507): Postgres and SQLite both honour `ON DELETE`,
 * so a `DROP TABLE` there detaches or empties the same children. Each folder
 * carries its own baseline, generated on a different day.
 */
const FOLDERS = {
  sqlite: {
    path: join(import.meta.dirname, "../migrations/sqlite"),
    baseline: "20261112161955_baseline",
  },
  postgres: {
    path: join(import.meta.dirname, "../migrations/postgres"),
    baseline: "20261112201552_baseline",
  },
} as const;

type Folder = keyof typeof FOLDERS;

/**
 * Every table this app's container serves a repository for, plus every table
 * one of those entities points a foreign key at: read from the booted
 * container rather than listed by hand, or by directory.
 *
 * ⚠️ The container, not `src/api/entities`: the entities are moving into the
 * `@lore/*` packages (#E75), and a directory walk would quietly cover fewer
 * tables with each move while staying green.
 *
 * Unless `PRAGMA foreign_keys=OFF` holds for it, drizzle-kit's rebuild
 * pattern (`CREATE __new`, `INSERT FROM SELECT`, `DROP old`, `RENAME`) fires
 * every constraint on the `DROP` — which for a CASCADE child is a silent
 * `DELETE` of every row, reported as a successful deploy. That cost all of
 * production once, in May 2026 (folio #F1359).
 *
 * ⚠️ Derived, because the hand-written list rotted exactly as a hand-written
 * list does. It named the tables the 2026-05 wipe reached and nothing added
 * since: `epics`, `areas`, `sigils` and its four aggregates, `folio_revisions`
 * and the two comment tables all arrived after it and were never added.
 *
 * **Every table, not only the cascade parents.** The parents are where the
 * silent wipe lives, and the FK walk is what finds them without anyone
 * maintaining a list. But `members` and `invitations` are cascade *children*
 * that nothing points at, so a parents-only list would have quietly dropped
 * two tables the 2026-05 incident actually destroyed — and a `DROP TABLE`
 * naming any of this app's tables deserves a human reading the migration
 * either way. The sanctioned ones are enumerated below.
 *
 * See `apps/lore/AGENTS.md` → "Migration safety on SQLite".
 */
const entityTables = async (): Promise<string[]> => {
  const alepha = Alepha.create({
    env: { LOG_LEVEL: "error", SERVER_PORT: 0, DATABASE_URL: ":memory:" },
  });
  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with(LoreCoreApi);
  alepha.with(LorePlanApi);
  alepha.with(LoreRememberApi);
  alepha.with(LoreShipApi);
  bootLore(alepha, ["api", "mcp"]);

  const tables = new Set<string>();
  for (const repository of alepha
    .inject(RepositoryProvider)
    .getRepositories()) {
    const entity = repository.entity;
    tables.add(entity.name);
    for (const field of Object.values(entity.schema.shape)) {
      if (!hasAttr(field, PG_REF)) continue;
      const config = getAttr(field, PG_REF) as PgRefOptions;
      // A ref can reach a table no repository of this container serves.
      tables.add(config.ref().entity.name);
    }
  }

  return [...tables].sort();
};

/**
 * The rebuilds that are deliberate, keyed by the migration that performs them.
 *
 * An entry is a claim that this exact migration drops this exact table on
 * purpose. It is not a blanket exemption: the table stays guarded in every
 * other migration, before and after. A migration newer than
 * `CASCADE_BASELINE` may still never drop a table with CASCADE or SET NULL
 * children, whatever its entry says.
 *
 * Empty since the 2026-11-12 baseline (#Q3497): every sanctioned drop lived in
 * a migration the baseline replaced, and git history keeps their reasons.
 */
const SANCTIONED_DROPS: Record<string, string[]> = {
  // A run without branch and statement coverage (#Q6715): `quality_runs` is a
  // leaf, rebuilt on SQLite to make the two columns nullable, every row
  // copied. Postgres drops the two constraints in place.
  "20261231160000_quality_partial_coverage": ["quality_runs"],
  // Quest usage and model prices (#Q6609): both leaves.
  "20261231183554_drop_quest_usage": ["model_prices", "quest_usage"],
  "20261231183703_drop_quest_usage": ["model_prices", "quest_usage"],
  // Lore's pull requests are gone (#Q5781, #E246): three migrations, children
  // first, so each table is a leaf when it goes and nothing else points at
  // any of them.
  "20261220205432_drop_pull_request_leaves": [
    "code_pull_request_comments",
    "code_pull_request_reviews",
    "landing_batch_sources",
  ],
  "20261220205458_drop_pull_request_leaves": [
    "code_pull_request_comments",
    "code_pull_request_reviews",
    "landing_batch_sources",
  ],
  "20261220205521_drop_pull_request_parents": [
    "code_pull_requests",
    "landing_batches",
  ],
  "20261220205539_drop_pull_request_parents": [
    "code_pull_requests",
    "landing_batches",
  ],
  "20261220205558_drop_pull_requests": ["pull_requests"],
  "20261220205611_drop_pull_requests": ["pull_requests"],
  // GuardedBatch replaced by SQLite/Postgres transactions (#Q5332): leaf table
  // referenced by nothing.
  "20261217144927_drop_batch_guards": ["batch_guards"],
  "20261217145006_drop_batch_guards": ["batch_guards"],
  // GitHub's hook delivery ids pass 2^53 (#Q5335): `github_redeliveries` is
  // a leaf, rebuilt on SQLite to make `hook_delivery_id` text, every row
  // copied. Postgres changes the column in place.
  "20261217042544_github_redelivery_id_text": ["github_redeliveries"],
  // Machine stats on `$analytics` (#Q5310): both tables are leaves, read
  // by nothing since, and losing their history is accepted (pre-v1).
  "20261216201245_machine_gauges": ["machine_stats", "machine_stat_hours"],
  "20261216201303_machine_gauges": ["machine_stats", "machine_stat_hours"],
  // Code accounts (#Q4969): `project_repositories` is a leaf, rebuilt to make
  // `installation_id` nullable and key it by forge, every row copied.
  // `pull_requests` has children and changes in place in the same migration.
  "20261215020550_code_accounts": ["project_repositories"],
  // The comment tables #E185 retired: every row was copied to `comments`
  // and the counts matched on the 2026-12-10 production backup (#Q4928).
  // Leaves, referenced by nothing.
  "20261213185509_drop_retired_comment_tables": [
    "quest_comments",
    "feedback_comments",
    "requirements_comments",
  ],
  "20261213185618_drop_retired_comment_tables": [
    "quest_comments",
    "feedback_comments",
    "requirements_comments",
  ],
  // The Go Bay's hosts are retired (#Q4968): leaves, emptied by the delete
  // above them in the same migration. `host_job_logs` is created again two
  // migrations later, so that `host_jobs` can be rebuilt without `host_id`
  // while no table hangs off it, empty since every job went with its host.
  "20261213163659_retire_go_hosts": [
    "analytics_host_stats_raw",
    "analytics_host_stats_rolled",
    "front_door_dns_records",
    "host_events",
    "host_inventories",
    "host_job_logs",
    "host_projects",
  ],
  "20261213163746_retire_go_hosts": [
    "analytics_host_stats_raw",
    "analytics_host_stats_rolled",
    "front_door_dns_records",
    "host_events",
    "host_inventories",
    "host_job_logs",
    "host_projects",
  ],
  "20261213163803_rebuild_host_jobs": ["host_jobs"],
  // Telegram chat gateway removed: two FK-free leaves, referenced by nothing.
  "20261210111343_drop_chat_telegram": [
    "chat_telegram_bots",
    "chat_telegram_links",
  ],
  "20261210111413_drop_chat_telegram": [
    "chat_telegram_bots",
    "chat_telegram_links",
  ],
  // Alepha AI leaves Lore (#E202, #Q4899): two FK-free leaves, referenced by
  // nothing.
  "20261210034738_remove_alepha_ai": ["ai_conversations", "ai_messages"],
  "20261210034823_remove_alepha_ai": ["ai_conversations", "ai_messages"],
  // The project AI budget for agents is removed (#Q4828): two leaves,
  // referenced by nothing.
  "20261209162630_drop_chat_agent_budgets": [
    "chat_agent_budgets",
    "chat_agent_charges",
  ],
  "20261209162736_drop_chat_agent_budgets": [
    "chat_agent_budgets",
    "chat_agent_charges",
  ],
  // The daily uniques table goes with analytics v2 (#Q4397): a leaf, a
  // cascade child of sigils with no child of its own.
  "20261128143734_drop_sigil_uniques_daily": ["sigil_uniques_daily"],
  "20261128143751_drop_sigil_uniques_daily": ["sigil_uniques_daily"],
  // Adoption is gone (#Q3628): a leaf, referenced by nothing.
  "20261115064301_automation_adoptions_dropped": ["automation_adoptions"],
  "20261115064310_automation_adoptions_dropped": ["automation_adoptions"],
  // Public projects are gone (#Q3833): a leaf, referenced by nothing.
  "20261117184516_drop_open_projects": ["project_exclusions"],
  "20261117184530_drop_open_projects": ["project_exclusions"],
  // The automation engine is deleted (#Q3896, deployed first): the five
  // tables go children first, and no other table references them (#Q3902).
  "20261119120831_automation_tables_dropped": [
    "automation_events",
    "automation_receipts",
    "automation_runs",
    "automation_variables",
    "automations",
  ],
  "20261119120909_automation_tables_dropped": [
    "automation_events",
    "automation_receipts",
    "automation_runs",
    "automation_variables",
    "automations",
  ],
  // Lore Build is removed (#Q4217): the five code tables reference only each
  // other, with restrict, and no other table references them.
  "20261124003838_remove_lore_build": [
    "code_blame_cache",
    "code_commit_parents",
    "code_commit_paths",
    "code_commits",
    "code_repositories",
  ],
  "20261124003908_remove_lore_build": [
    "code_blame_cache",
    "code_commit_parents",
    "code_commit_paths",
    "code_commits",
    "code_repositories",
  ],
  // Chat agents answer through Alepha AI only (#Q4273): `@lore`'s host
  // engine per project, a leaf referenced by nothing.
  "20261124224232_chat_host_engine_dropped": ["chat_lore_engines"],
  "20261124224246_chat_host_engine_dropped": ["chat_lore_engines"],
  // Agent automations become triggers on prompts (#Q4277): a leaf, since
  // host_jobs.automation_id was a soft reference, dropped with its index.
  "20261124234229_prompt_triggers": ["agent_automations"],
  "20261124234246_prompt_triggers": ["agent_automations"],
  // A project's copies of the prompts (#Q4281): a leaf, nothing reads it.
  "20261125010314_project_prompts_dropped": ["project_prompts"],
  "20261125010323_project_prompts_dropped": ["project_prompts"],
};

/**
 * Every applied migration, oldest first. `.archive/` (superseded
 * migrations — unrelated to this app's Archive/Folios feature) and any
 * stray file are skipped: a migration is a directory holding a
 * `migration.sql`.
 */
const migrationDirs = (folder: Folder = "sqlite"): string[] =>
  readdirSync(FOLDERS[folder].path)
    .filter((entry) =>
      existsSync(join(FOLDERS[folder].path, entry, "migration.sql")),
    )
    .sort();

const migrationSql = (dir: string, folder: Folder = "sqlite"): string =>
  readFileSync(join(FOLDERS[folder].path, dir, "migration.sql"), "utf8");

/**
 * Drop whole-line `--` comments so the scan reads statements, not prose.
 *
 * A migration that drops tables has to explain itself, and that explanation
 * necessarily names the tables it is careful NOT to touch — which the naive
 * scan then reports as the very thing it was written to prevent.
 */
const statementsOnly = (sql: string): string =>
  sql.replace(/^[ \t]*--.*$/gm, "");

/**
 * The guarded tables this migration drops without being sanctioned for it.
 *
 * Extracted so the guard below and the self-test that proves it bites are the
 * same code — a scanner nothing ever runs against a real violation is a
 * scanner that reports success for the wrong reason.
 */
const unsanctionedDrops = (
  dir: string,
  sql: string,
  guarded: string[],
  sanctionedDrops: Record<string, string[]> = SANCTIONED_DROPS,
): string[] => {
  const sanctioned = sanctionedDrops[dir] ?? [];
  return guarded.filter(
    (table) =>
      !sanctioned.includes(table) &&
      new RegExp(`DROP\\s+TABLE[^;]*\\b${table}\\b`, "i").test(sql),
  );
};

/**
 * The migration every later one is held to the cascade refusal against: the
 * 2026-11-12 baseline (#Q3497), which creates the whole schema and drops
 * nothing. The refusal itself dates from #Q2602.
 */
const CASCADE_BASELINE = FOLDERS.sqlite.baseline;

/**
 * The slice of a drizzle-kit snapshot.json this guard reads: its foreign keys.
 */
interface SnapshotDdl {
  ddl: Array<{
    entityType: string;
    table?: string;
    tableTo?: string;
    columns?: string[];
    onDelete?: string;
  }>;
}

type SnapshotEntry = SnapshotDdl["ddl"][number] & { name?: string };

/**
 * One change of a drizzle-kit `diff` snapshot: the postgres folder keeps a
 * full `ddl` in its baseline only, and every later snapshot as a list of
 * these, keyed `<entityType>\0[schema, table, name?]`.
 */
interface SnapshotDelta {
  op: string;
  key?: string;
  row?: SnapshotEntry;
  set?: Record<string, unknown>;
}

const readSnapshot = (
  dir: string,
  folder: Folder,
): { ddl?: SnapshotEntry[]; deltas?: SnapshotDelta[] } =>
  JSON.parse(
    readFileSync(join(FOLDERS[folder].path, dir, "snapshot.json"), "utf8"),
  );

/**
 * Replays the deltas of one `diff` snapshot onto the foreign keys before it:
 * created, dropped, renamed and altered keys, renamed key columns, and
 * renamed or dropped tables.
 * Indexes and the rest are not this guard's concern.
 */
const replayForeignKeys = (
  fks: SnapshotEntry[],
  deltas: SnapshotDelta[],
): SnapshotEntry[] => {
  let next = fks.map((fk) => ({ ...fk }));
  for (const delta of deltas) {
    if (delta.op === "create") {
      if (delta.row?.entityType === "fks") next.push({ ...delta.row });
      continue;
    }
    const [kind, path] = (delta.key ?? "").split("\0");
    if (!path) continue;
    const [, table, name] = JSON.parse(path) as string[];
    if (kind === "tables") {
      if (delta.op === "drop")
        next = next.filter((fk) => fk.table !== table && fk.tableTo !== table);
      if (delta.op === "rename" && typeof delta.set?.name === "string") {
        const renamed = delta.set.name;
        for (const fk of next) {
          if (fk.table === table) fk.table = renamed;
          if (fk.tableTo === table) fk.tableTo = renamed;
        }
      }
    }
    if (
      kind === "columns" &&
      delta.op === "rename" &&
      typeof delta.set?.name === "string"
    ) {
      const renamed = delta.set.name;
      for (const fk of next)
        if (fk.table === table)
          fk.columns = fk.columns?.map((column) =>
            column === name ? renamed : column,
          );
    }
    if (kind === "fks") {
      const match = (fk: SnapshotEntry) =>
        fk.table === table && fk.name === name;
      if (delta.op === "drop") next = next.filter((fk) => !match(fk));
      if (delta.op === "rename" || delta.op === "alter")
        for (const fk of next) if (match(fk)) Object.assign(fk, delta.set);
    }
  }
  return next;
};

/**
 * The foreign keys as they stand after `dir`. A sqlite snapshot carries its
 * whole `ddl`; a postgres one after the baseline is a `diff`, so its folder is
 * replayed from the last full snapshot up to `dir`.
 */
const migrationSnapshot = (
  dir: string,
  folder: Folder = "sqlite",
): SnapshotDdl => {
  const own = readSnapshot(dir, folder);
  if (own.ddl) return { ddl: own.ddl };
  const dirs = migrationDirs(folder);
  let fks: SnapshotEntry[] = [];
  for (const each of dirs.slice(0, dirs.indexOf(dir) + 1)) {
    const snapshot = readSnapshot(each, folder);
    fks = snapshot.ddl
      ? snapshot.ddl.filter((entry) => entry.entityType === "fks")
      : replayForeignKeys(fks, snapshot.deltas ?? []);
  }
  return { ddl: fks };
};

/**
 * Every table a migration drops, bare or inside drizzle-kit's rebuild pattern
 * (`CREATE TABLE __new_x`, copy, `DROP TABLE x`, `RENAME TO x`): the rebuild
 * carries a plain `DROP TABLE x` too, so one pattern finds both. Comments are
 * skipped, as in `unsanctionedDrops`.
 */
const droppedTables = (sql: string): string[] => [
  ...new Set(
    [
      ...statementsOnly(sql).matchAll(
        /DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?[`"]?(\w+)[`"]?/gi,
      ),
    ].map((match) => match[1]),
  ),
];

/**
 * The children a `DROP TABLE` of `table` would empty or detach, read from the
 * snapshot the migration runs AGAINST (the previous migration's), never from
 * the current entities: a migration that deletes an entity, or removes a ref in
 * the same change, would otherwise vanish from the walk.
 *
 * CASCADE deletes the child rows and SET NULL detaches them, both silently.
 * RESTRICT and NO ACTION make the drop fail and roll the migration back, so
 * neither is listed. A self-reference is not a child: its rows leave with the
 * table.
 */
const destructiveChildren = (table: string, previous: SnapshotDdl): string[] =>
  previous.ddl
    .filter(
      (entry) =>
        entry.entityType === "fks" &&
        entry.tableTo === table &&
        entry.table !== table &&
        (entry.onDelete === "CASCADE" || entry.onDelete === "SET NULL"),
    )
    .map((fk) => `${fk.table}.${(fk.columns ?? []).join(",")} (${fk.onDelete})`)
    .sort();

/**
 * What a migration newer than `CASCADE_BASELINE` may not drop.
 *
 * - A table with CASCADE or SET NULL children, **whatever `SANCTIONED_DROPS`
 *   says**: no entry can excuse it. Remove a column with `DROP COLUMN`
 *   instead, which drizzle-kit generates on its own for a column with no FK.
 * - Any other table without a `SANCTIONED_DROPS` entry for this migration,
 *   whether or not an entity still declares it.
 *
 * The framework's `alepha-allow-drop-table` marker is checked separately, by
 * `check:migrations`; a sanctioned leaf needs both.
 */
const dropViolations = (
  dir: string,
  sql: string,
  previous: SnapshotDdl,
  sanctionedDrops: Record<string, string[]> = SANCTIONED_DROPS,
  baseline: string = CASCADE_BASELINE,
): string[] => {
  if (dir <= baseline) return [];
  const sanctioned = sanctionedDrops[dir] ?? [];
  return droppedTables(sql).flatMap((table) => {
    const children = destructiveChildren(table, previous);
    if (children.length > 0) {
      return [
        `${table} has children it would wipe or detach: ${children.join(", ")}. ` +
          `No SANCTIONED_DROPS entry can excuse that: see "Migration safety on SQLite" in apps/lore/AGENTS.md.`,
      ];
    }
    return sanctioned.includes(table)
      ? []
      : [`${table} is dropped without a SANCTIONED_DROPS entry`];
  });
};

/**
 * Replays the SQLite folder (and `extra` migrations after it) into an empty
 * database, as the migrator does, with foreign keys off. `legacy` runs it
 * with `legacy_alter_table` on, as some platforms' SQLite builds do: a
 * table rename then leaves the other tables' `REFERENCES` on the old name
 * (#Q5790).
 */
const replaySqlite = (legacy: boolean, extra: string[] = []) => {
  const db = new DatabaseSync(":memory:", {
    enableForeignKeyConstraints: false,
  });
  for (const sql of [
    ...migrationDirs().map((dir) => migrationSql(dir)),
    ...extra,
  ]) {
    // Each migration starts as the migrator runs it, foreign keys off, and
    // in the build's own rename mode: a migration that sets either keeps
    // it to itself. (With foreign keys on, even a legacy rename rewrites
    // the keys.)
    db.exec("PRAGMA foreign_keys=OFF");
    if (legacy) db.exec("PRAGMA legacy_alter_table=ON");
    for (const statement of sql.split("--> statement-breakpoint")) {
      if (statement.trim()) db.exec(statement);
    }
  }
  return db;
};

/**
 * Every foreign key naming a table the schema does not hold, as
 * `table.column -> missing`: a write checking it fails with "no such table".
 */
const danglingForeignKeys = (db: DatabaseSync): string[] => {
  const tables = (
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all() as Array<{ name: string }>
  ).map((row) => row.name);
  const present = new Set(tables);
  const out: string[] = [];
  for (const table of tables) {
    const keys = db
      .prepare(`PRAGMA foreign_key_list(\`${table}\`)`)
      .all() as Array<{ table: string; from: string }>;
    for (const key of keys) {
      if (!present.has(key.table)) {
        out.push(`${table}.${key.from} -> ${key.table}`);
      }
    }
  }
  return out.sort();
};

describe("migration safety", () => {
  it("never drops a table this app owns, unsanctioned, in either folder", async ({
    expect,
  }) => {
    const guarded = [...(await entityTables())];
    const dirs = migrationDirs();
    expect(migrationDirs("postgres").length).toBeGreaterThan(0);

    // A guard that silently scans nothing is worse than no guard. Both halves:
    // an empty migration directory, and an entity walk that imported nothing.
    expect(dirs.length).toBeGreaterThan(0);
    expect(guarded.length).toBeGreaterThan(20);

    for (const table of [
      // The tables the 2026-05 wipe reached that still exist. The list is derived now,
      // but these are the incident and must never fall out of it silently.
      "projects",
      "quests",
      "folios",
      "users",
      "feedback",
      // Arrived after the incident and were never added to the hand-written
      // list. Pinned because they are the reason it was replaced: every one of
      // them was unguarded until the walk started producing them.
      "epics",
      "areas",
      "sigils",
      "sigil_sessions",
      "sigil_visits",
      "sigil_error_groups",
      "folio_revisions",
    ]) {
      expect(guarded, `${table} is no longer guarded`).toContain(table);
    }

    for (const folder of ["sqlite", "postgres"] as const) {
      for (const dir of migrationDirs(folder)) {
        expect(
          unsanctionedDrops(
            dir,
            statementsOnly(migrationSql(dir, folder)),
            guarded,
          ),
          `${folder}/${dir} drops a table this app owns without a SANCTIONED_DROPS entry`,
        ).toEqual([]);
      }
    }
  });

  it("catches a synthetic migration that drops a guarded table", async ({
    expect,
  }) => {
    const guarded = [...(await entityTables())];

    // Exactly what drizzle-kit emits for a rebuild, and the shape that wiped
    // production: the DROP is the third statement, wrapped in the innocuous
    // create/copy/rename around it.
    const rebuild = `
      CREATE TABLE \`__new_projects\` (\`id\` integer PRIMARY KEY);
      INSERT INTO \`__new_projects\` SELECT \`id\` FROM \`projects\`;
      DROP TABLE \`projects\`;
      ALTER TABLE \`__new_projects\` RENAME TO \`projects\`;
    `;
    expect(
      unsanctionedDrops("20990101000000_synthetic", rebuild, guarded),
    ).toEqual(["projects"]);

    // A sanctioned drop is sanctioned only in its own migration.
    const sanctioned = { "20990101000000_sanctioned": ["sigils"] };
    expect(
      unsanctionedDrops(
        "20990101000000_sanctioned",
        "DROP TABLE `sigils`;",
        guarded,
        sanctioned,
      ),
    ).toEqual([]);
    expect(
      unsanctionedDrops(
        "20990101000000_synthetic",
        "DROP TABLE `sigils`;",
        guarded,
        sanctioned,
      ),
    ).toEqual(["sigils"]);
  });

  it("never drops a table with children after the baseline, sanctioned or not, in either folder", ({
    expect,
  }) => {
    for (const folder of ["sqlite", "postgres"] as const) {
      const { baseline } = FOLDERS[folder];
      const dirs = migrationDirs(folder);
      expect(dirs).toContain(baseline);

      for (const dir of dirs.slice(dirs.indexOf(baseline) + 1)) {
        const previous = migrationSnapshot(dirs[dirs.indexOf(dir) - 1], folder);
        expect(
          dropViolations(
            dir,
            migrationSql(dir, folder),
            previous,
            SANCTIONED_DROPS,
            baseline,
          ),
          `${folder}/${dir} drops a table it may not`,
        ).toEqual([]);
      }
    }
  });

  it("reads the postgres folder's foreign keys, so its cascade refusal bites", ({
    expect,
  }) => {
    const { baseline } = FOLDERS.postgres;
    const previous = migrationSnapshot(baseline, "postgres");
    const [violation] = dropViolations(
      "20990101000000_synthetic",
      'DROP TABLE "projects" CASCADE;',
      previous,
      { "20990101000000_synthetic": ["projects"] },
      baseline,
    );
    expect(violation).toMatch(/^projects has children it would wipe or detach/);
  });

  it("replays a postgres diff snapshot to the same foreign keys as the sqlite folder", ({
    expect,
  }) => {
    const keys = (folder: Folder) => {
      const dirs = migrationDirs(folder);
      return [
        ...new Set(
          migrationSnapshot(dirs[dirs.length - 1], folder)
            .ddl.filter((entry) => entry.entityType === "fks")
            .map(
              (fk) =>
                `${fk.table}.${(fk.columns ?? []).join(",")} -> ${fk.tableTo} (${fk.onDelete})`,
            ),
        ),
      ].sort();
    };
    // Both folders describe one schema: a replay that missed a rename, a drop
    // or a key added after the baseline would differ here.
    expect(keys("postgres")).toEqual(keys("sqlite"));
  });

  describe("the cascade refusal", () => {
    const fk = (table: string, tableTo: string, onDelete: string) => ({
      entityType: "fks",
      table,
      tableTo,
      columns: [`${tableTo}_id`],
      onDelete,
    });
    const after = "20990101000000_synthetic";

    it("refuses the 2026-05 rebuild even when it is sanctioned", ({
      expect,
    }) => {
      // `0023_special_purifiers` predates the baseline migration and is not on
      // disk, so its shape is rebuilt here: `campaigns` with CASCADE children,
      // dropped by drizzle-kit's rebuild to move a column default.
      const previous = {
        ddl: [
          fk("characters", "campaigns", "CASCADE"),
          fk("quests", "campaigns", "CASCADE"),
          fk("folios", "campaigns", "CASCADE"),
        ],
      };
      const rebuild = `
        PRAGMA foreign_keys=OFF;--> statement-breakpoint
        CREATE TABLE \`__new_campaigns\` (\`id\` integer PRIMARY KEY);--> statement-breakpoint
        INSERT INTO \`__new_campaigns\` SELECT \`id\` FROM \`campaigns\`;--> statement-breakpoint
        -- alepha-allow-drop-table: the default moved
        DROP TABLE \`campaigns\`;--> statement-breakpoint
        ALTER TABLE \`__new_campaigns\` RENAME TO \`campaigns\`;--> statement-breakpoint
        PRAGMA foreign_keys=ON;
      `;

      const [violation] = dropViolations(after, rebuild, previous, {
        [after]: ["campaigns"],
      });
      expect(violation).toContain("campaigns has children");
      expect(violation).toContain("characters.campaigns_id (CASCADE)");
      expect(violation).toContain("Migration safety");
    });

    it("refuses a parent whose only children are SET NULL", ({ expect }) => {
      const previous = {
        ddl: [
          fk("project_errors", "sigils", "SET NULL"),
          fk("app_instances", "sigils", "SET NULL"),
        ],
      };

      expect(
        dropViolations(after, "DROP TABLE `sigils`;", previous, {
          [after]: ["sigils"],
        }),
      ).toEqual([
        expect.stringContaining(
          "app_instances.sigils_id (SET NULL), project_errors.sigils_id (SET NULL)",
        ),
      ]);
    });

    it("ignores RESTRICT children and self-references", ({ expect }) => {
      const previous = {
        ddl: [
          fk("audits", "quests", "RESTRICT"),
          fk("quests", "quests", "SET NULL"),
        ],
      };

      expect(
        dropViolations(after, "DROP TABLE `quests`;", previous, {
          [after]: ["quests"],
        }),
      ).toEqual([]);
    });

    it("accepts a sanctioned leaf rebuild, and only a sanctioned one", ({
      expect,
    }) => {
      // `folio_blobs` points at its parents and nothing points at it.
      const previous = {
        ddl: [
          fk("folio_blobs", "projects", "CASCADE"),
          fk("folio_blobs", "folios", "CASCADE"),
        ],
      };
      const rebuild = `
        CREATE TABLE \`__new_folio_blobs\` (\`id\` text PRIMARY KEY);--> statement-breakpoint
        INSERT INTO \`__new_folio_blobs\` SELECT \`id\` FROM \`folio_blobs\`;--> statement-breakpoint
        -- alepha-allow-drop-table: folio_blobs is a leaf
        DROP TABLE \`folio_blobs\`;--> statement-breakpoint
        ALTER TABLE \`__new_folio_blobs\` RENAME TO \`folio_blobs\`;
      `;

      expect(
        dropViolations(after, rebuild, previous, { [after]: ["folio_blobs"] }),
      ).toEqual([]);
      expect(dropViolations(after, rebuild, previous, {})).toEqual([
        "folio_blobs is dropped without a SANCTIONED_DROPS entry",
      ]);
    });
  });

  it("leaves no foreign key naming a missing table, whatever the SQLite build's rename mode (#Q5790)", ({
    expect,
  }) => {
    expect(danglingForeignKeys(replaySqlite(false))).toEqual([]);
    expect(danglingForeignKeys(replaySqlite(true))).toEqual([]);
  });

  it("catches a synthetic rename that leaves a foreign key behind (#Q5790)", ({
    expect,
  }) => {
    const parent = [
      "CREATE TABLE `kennels` (`id` text PRIMARY KEY);--> statement-breakpoint",
      "CREATE TABLE `dogs` (`id` text PRIMARY KEY, `kennel_id` text REFERENCES `kennels`(`id`));--> statement-breakpoint",
      "ALTER TABLE `kennels` RENAME TO `shelters`;",
    ].join("\n");
    expect(danglingForeignKeys(replaySqlite(true, [parent]))).toEqual([
      "dogs.kennel_id -> kennels",
    ]);
    expect(danglingForeignKeys(replaySqlite(false, [parent]))).toEqual([]);
  });

  it("boots a fresh database with the sigil family present", async ({
    expect,
  }) => {
    // `sigils` carries FKs to `projects` and `users`, and the model builder
    // resolves every `db.ref(...)` eagerly at boot — so each referenced table
    // needs a repository too or schema sync throws before any assertion runs.
    class Repos {
      organizations = $repository(organizations);
      projects = $repository(projects);
      users = $repository(users);
      sigils = $repository(sigils);
      projectErrors = $repository(projectErrors);
      sessions = $repository(sigilSessions);
      visits = $repository(sigilVisits);
      errorGroups = $repository(sigilErrorGroups);
    }

    // `DATABASE_URL` is a Postgres URL under the repo-root vitest config and
    // unset under this app's own — pinned here so the spec means the same
    // thing from both.
    const alepha = Alepha.create({ env: { DATABASE_URL: ":memory:" } }).with(
      Repos,
    );
    const repos = alepha.inject(Repos);
    await alepha.start();

    // Queried one by one rather than in a loop: each repository's `findMany`
    // is generic over its own entity, and an array of them collapses to a
    // union of signatures TypeScript refuses to call.
    expect(await repos.sigils.findMany({ limit: 1 })).toEqual([]);
    expect(await repos.projectErrors.findMany({ limit: 1 })).toEqual([]);
    expect(await repos.sessions.findMany({ limit: 1 })).toEqual([]);
    expect(await repos.visits.findMany({ limit: 1 })).toEqual([]);
    expect(await repos.errorGroups.findMany({ limit: 1 })).toEqual([]);
  });
});
