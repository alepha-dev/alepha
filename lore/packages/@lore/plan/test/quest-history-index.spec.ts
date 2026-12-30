import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Alepha, z } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaEmail } from "alepha/email";
import {
  LogDestinationProvider,
  MemoryDestinationProvider,
} from "alepha/logger";
import { AlephaOrm, DatabaseProvider, sql } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import { LorePlanApi, QuestFlowService } from "../src/api/index.ts";
import { ProjectReportsService } from "../src/api/services/ProjectReportsService.ts";
import { ReportQuestReads } from "../src/api/services/ReportQuestReads.ts";
import { WorkTestEntities } from "../src/testing/index.ts";

/**
 * `alepha test --dialect postgres` moves this suite onto Postgres.
 */
const onPostgres = process.env.DATABASE_TEST_DIALECT === "postgres";

/**
 * Runs a statement's `EXPLAIN` inside the server: a generic plan keeps its
 * `$n` unbound, and the driver binds every statement it sends.
 */
const explainFunction = (schema: string) =>
  sql.raw(`CREATE OR REPLACE FUNCTION "${schema}".generic_plan(statement text)
    RETURNS TABLE ("QUERY PLAN" text) LANGUAGE plpgsql AS $$
    BEGIN RETURN QUERY EXECUTE 'EXPLAIN (GENERIC_PLAN) ' || statement; END $$`);

const day = 86_400_000;
const hour = 3_600_000;

/**
 * The reads of `quests.history` (#Q5953) find their few quests through a
 * partial index, and answer what a read of every history answers.
 *
 * The plan is read off the statement the driver sent, taken from the SQL trace
 * log: the thing under test is whether the database can prove that THIS
 * statement asks for rows of the index. On Postgres it is asked for the plan it
 * would reuse for every value (`GENERIC_PLAN`), the one a bound pattern loses
 * the index in.
 */
describe("The quest history reads", () => {
  let alepha: Alepha;
  let repos: WorkTestEntities;
  let database: DatabaseProvider;
  let logs: MemoryDestinationProvider;
  let dir: string;
  let projectId: number;
  let now: number;
  let userId: string;

  const QUESTS = 400;
  const iso = (ago: number) => new Date(now - ago).toISOString();
  const entry = (action: string, ago: number) => ({
    at: iso(ago),
    by: userId,
    action,
  });

  const boot = async (env: Record<string, unknown> = {}) => {
    alepha = Alepha.create({
      env: {
        LOG_LEVEL: "trace",
        SERVER_PORT: 0,
        DATABASE_URL: onPostgres
          ? ":memory:"
          : `sqlite://${join(dir, "lore.db")}`,
        ...env,
      },
    }).with({
      provide: LogDestinationProvider,
      use: MemoryDestinationProvider,
    });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    alepha.with(LorePlanApi);
    repos = alepha.inject(WorkTestEntities);
    await alepha.start();
    logs = alepha.inject(MemoryDestinationProvider);
    database = alepha.inject(DatabaseProvider);
  };

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "lore-quest-history-"));
    await boot();
    now = alepha.inject(DateTimeProvider).nowMillis();

    userId = (await repos.users.create({})).id;
    projectId = (
      await repos.projects.create({ title: "Acme", createdBy: userId } as never)
    ).id;
    await repos.capabilities.create({ projectId, key: "plan", options: {} });

    // Five quests with a past, among many whose history says nothing of it.
    const past: Record<number, Record<string, unknown>> = {
      // Four hours of work, one of them on hold.
      1: {
        acceptedAt: iso(6 * hour),
        completedAt: iso(2 * hour),
        history: [entry("held", 5 * hour), entry("unheld", 4 * hour)],
      },
      // Shelved, then back.
      2: {
        history: [entry("shelved", 4 * day), entry("unshelved", 2 * day)],
      },
      // Started, then handed back.
      3: {
        history: [entry("assigned", 4 * day), entry("unassigned", 2 * day)],
      },
      4: { history: [entry("assigned", 4 * day), entry("stopped", 2 * day)] },
      5: { history: [{ ...entry("moved", 4 * day), column: "Doing" }] },
    };
    const rows = Array.from({ length: QUESTS }, (_, i) => ({
      projectId,
      shortId: i + 1,
      title: `Quest ${i + 1}`,
      description: "",
      area: "api",
      priority: "medium",
      createdBy: userId,
      createdAt: iso(10 * day),
      history: [entry("updated", 9 * day)],
      ...(i >= QUESTS / 2 || past[i + 1]
        ? {}
        : { acceptedAt: iso(6 * hour), completedAt: iso(2 * hour) }),
      ...past[i + 1],
    }));
    for (let i = 0; i < rows.length; i += 100) {
      await repos.quests.createMany(rows.slice(i, i + 100) as never);
    }
    if (onPostgres) {
      // Autovacuum would, in its own time.
      await database.run(sql.raw("ANALYZE quests"), z.object({}));
      return;
    }
    // The server is restarted: the ORM gives SQLite its statistics then.
    // Without them it keeps to the older index: the answer is the same, not
    // its cost.
    await alepha.stop();
    await boot({ DATABASE_SYNC: false });
  });

  afterEach(async () => {
    await alepha.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  const historyPlans = async (call: () => Promise<unknown>) => {
    const before = logs.logs.length;
    await call();
    const statements = logs.logs
      .slice(before)
      .map((it) => String(it.message))
      .filter((it) => /^\s*select/i.test(it) && it.includes('"history"'));
    return Promise.all(
      statements.map(async (statement) => {
        const plan = await database.run(
          onPostgres
            ? sql`SELECT * FROM ${sql.identifier(database.schema)}.generic_plan(${statement})`
            : sql.raw(`EXPLAIN QUERY PLAN ${statement.replace(/\?/g, "1")}`),
          z.object({
            detail: z.string().optional(),
            "QUERY PLAN": z.string().optional(),
          }),
        );
        return plan.map((row) => row.detail ?? row["QUERY PLAN"]).join("\n");
      }),
    );
  };

  it("are served by their partial index", async ({ expect }) => {
    if (onPostgres) await database.execute(explainFunction(database.schema));
    const reads = alepha.inject(ReportQuestReads);
    const reports = alepha.inject(ProjectReportsService);
    const flow = alepha.inject(QuestFlowService);
    const scope = await reports.scopeOf(projectId, {});

    const completed = await historyPlans(() =>
      reads.completed(scope, undefined, iso(0)),
    );
    const cycle = await historyPlans(() =>
      reports.medianCycleTimeHours(projectId, {}),
    );
    const snapshot = await historyPlans(() =>
      flow.snapshot(projectId, iso(0).slice(0, 10)),
    );

    const nightly = await historyPlans(() =>
      flow.snapshotAll(iso(0).slice(0, 10)),
    );

    // One statement each: no other read of a history.
    expect(completed).toEqual([
      expect.stringContaining("quests_history_held_idx"),
    ]);
    expect(cycle).toEqual([expect.stringContaining("quests_history_held_idx")]);
    expect(snapshot).toEqual([
      expect.stringContaining("quests_history_flow_idx"),
    ]);
    expect(nightly).toEqual([
      expect.stringContaining("quests_history_flow_idx"),
    ]);
  });

  it("answer what reading every history does", async ({ expect }) => {
    const reads = alepha.inject(ReportQuestReads);
    const reports = alepha.inject(ProjectReportsService);
    const flow = alepha.inject(QuestFlowService);
    const done = await reads.completed(
      await reports.scopeOf(projectId, {}),
      undefined,
      iso(0),
    );

    expect(done).toHaveLength(QUESTS / 2 - 4);
    expect(done.find((it) => it.shortId === 1)?.cycle).toBe(180);
    expect(done.find((it) => it.shortId === 6)?.cycle).toBe(240);
    expect(await reports.medianCycleTimeHours(projectId, {})).toBe(4);

    // Three days ago: 2 was shelved, 3 and 4 in progress, the rest to do.
    const [point] = await flow.points(
      projectId,
      [iso(3 * day).slice(0, 10)],
      {},
    );
    expect(point).toMatchObject({
      todo: QUESTS - 3,
      inProgress: 2,
      onHold: 0,
      done: 0,
    });
  });
});
