import { Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity, type UserAccountToken } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  LoreShipApi,
  ProjectErrorController,
  SigilIngestService,
} from "../src/api/index.ts";
import { RunErrorService } from "../src/api/services/RunErrorService.ts";
import { UptimeErrorService } from "../src/api/services/UptimeErrorService.ts";
import {
  projectErrorEvents,
  projectErrors,
  type Sigil,
  sigils,
} from "../src/schemas/index.ts";
import { createTestProject, DeployTestEntities } from "../src/testing/index.ts";

class Repos {
  sigils = $repository(sigils);
  errors = $repository(projectErrors);
  events = $repository(projectErrorEvents);
}

const setup = async () => {
  const alepha = Alepha.create({
    env: { LOG_LEVEL: "error", DATABASE_URL: ":memory:" },
  });
  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with(LoreShipApi);
  const entities = alepha.inject(DeployTestEntities);
  const repos = alepha.inject(Repos);
  const runs = alepha.inject(RunErrorService);
  const uptime = alepha.inject(UptimeErrorService);
  const dateTime = alepha.inject(DateTimeProvider);
  await alepha.start();
  const created = await entities.users.create({});
  const owner: UserAccountToken = { id: created.id, roles: ["user"] };
  const project = await createTestProject(alepha, { createdBy: owner.id });
  const sigil: Sigil = await repos.sigils.create({
    projectId: project.id,
    name: "acme/production",
    tokenHash: "hash-seen",
    tokenPrefix: "sg_seen",
    kinds: ["errors"],
  });
  return {
    alepha,
    entities,
    repos,
    runs,
    uptime,
    dateTime,
    owner,
    projectId: project.id,
    sigil,
    errors: alepha.inject(ProjectErrorController),
    ingest: alepha.inject(SigilIngestService),
  };
};

type World = Awaited<ReturnType<typeof setup>>;

const report = (
  w: World,
  message: string,
  origin: "client" | "server" = "server",
) =>
  w.ingest.absorb(w.sigil, {
    errors: [
      {
        name: "TypeError",
        message,
        stack: `TypeError: ${message}\n    at ${message.replace(/\s+/g, "_")} (app.js:12:3)`,
        sourceUrl: "https://acme.example/cart",
        origin,
      },
    ],
  } as never);

const group = async (w: World, message: string) => {
  const [row] = await w.repos.errors.findMany({
    where: { message: { eq: message } },
  });
  if (!row) throw new Error(`no group "${message}"`);
  return row;
};

const at = (w: World, errorId: number) => ({
  params: { projectId: w.projectId, errorId },
});

const outage = (
  w: World,
  monitorId: string,
  kind: "opened" | "closed",
  when: string,
) =>
  w.uptime.handle({
    kind,
    monitor: {
      id: monitorId,
      projectId: w.projectId,
      name: "Home",
      target: "https://acme.example/",
      statusSince: when,
    },
    incident: {
      cause: "status",
      lastError: "HTTP 500",
      startedAt: when,
      ...(kind === "closed" ? { endedAt: when } : {}),
    },
  } as never);

const resolve = (w: World, errorId: number) =>
  w.errors.resolveProjectError.run(at(w, errorId), { user: w.owner });

const listed = async (w: World, errorId: number) => {
  const { items } = await w.errors.listProjectErrors.run(
    { params: { projectId: w.projectId }, query: { includeResolved: true } },
    { user: w.owner },
  );
  const item = items.find((candidate) => candidate.id === errorId);
  if (!item) throw new Error(`error ${errorId} is not listed`);
  return item;
};

const kinds = async (w: World, errorId: number) =>
  (
    await w.repos.events.findMany({
      where: { projectErrorId: { eq: errorId } },
    })
  ).map((event) => [event.kind, event.actorId ?? null]);

const later = (w: World) => w.dateTime.travel([1, "minute"]);

/**
 * A resolved error its app reports again goes back to open (#Q5198): the
 * fix did not hold, and the open inbox is where that shows. Lore reopens it,
 * says so in its thread, and clears the date of the resolve it undoes
 * (#Q4466). A forwarded error keeps its quest. Run and uptime errors reopen
 * by themselves too, each on its own path.
 */
describe("an error reported again after it was resolved", () => {
  let w: World;
  beforeEach(async () => {
    w = await setup();
  });
  afterEach(async () => {
    await w.alepha.stop();
  });

  it("goes back to open, loses its resolve date and says Lore reopened it", async ({
    expect,
  }) => {
    await report(w, "cart is empty");
    const row = await group(w, "cart is empty");
    await resolve(w, row.id);
    expect((await listed(w, row.id)).resolvedAt).toBeTruthy();

    await later(w);
    await report(w, "cart is empty");

    const item = await listed(w, row.id);
    expect(item.status).toBe("open");
    expect(item.resolvedAt).toBeUndefined();
    expect(item.count).toBe(2);
    expect(await kinds(w, row.id)).toEqual([
      ["resolved", w.owner.id],
      ["sigil_reopened", null],
    ]);
    // The open inbox lists it again, and counts it.
    const { items, openCount } = await w.errors.listProjectErrors.run(
      { params: { projectId: w.projectId }, query: {} },
      { user: w.owner },
    );
    expect(items.map((it) => it.id)).toContain(row.id);
    expect(openCount).toBe(1);
  });

  it("reopens a browser error the same way", async ({ expect }) => {
    await report(w, "button is null", "client");
    const row = await group(w, "button is null");
    await resolve(w, row.id);
    await later(w);
    await report(w, "button is null", "client");
    expect((await listed(w, row.id)).status).toBe("open");
  });

  it("leaves an open error open and a forwarded one forwarded, with no line", async ({
    expect,
  }) => {
    await report(w, "still open");
    const open = await group(w, "still open");
    await report(w, "still open");
    expect((await listed(w, open.id)).status).toBe("open");
    expect(await kinds(w, open.id)).toEqual([]);

    await report(w, "on a quest");
    const forwarded = await group(w, "on a quest");
    await w.repos.errors.updateById(forwarded.id, { status: "quest:77" });
    await later(w);
    await report(w, "on a quest");
    expect((await listed(w, forwarded.id)).status).toBe("quest:77");
    expect(await kinds(w, forwarded.id)).toEqual([]);
  });

  it("a resolved error silent since keeps its date when resolved again, and writes no second line", async ({
    expect,
  }) => {
    await report(w, "cart is empty");
    const row = await group(w, "cart is empty");
    await resolve(w, row.id);
    const first = (await listed(w, row.id)).resolvedAt;

    await later(w);
    await resolve(w, row.id);
    expect((await listed(w, row.id)).resolvedAt).toBe(first);
    expect(await w.repos.events.count()).toBe(1);

    // Reported again, then resolved again: a new date and a new line.
    await later(w);
    await report(w, "cart is empty");
    await later(w);
    await resolve(w, row.id);
    const item = await listed(w, row.id);
    expect(item.status).toBe("resolved");
    expect(item.resolvedAt).not.toBe(first);
    expect(await kinds(w, row.id)).toEqual([
      ["resolved", w.owner.id],
      ["sigil_reopened", null],
      ["resolved", w.owner.id],
    ]);
  });

  it("a run error resolved by a passing run carries the date, and loses it when a failing run reopens it", async ({
    expect,
  }) => {
    const fail = (useCaseRunId: number) =>
      w.runs.failed({
        projectId: w.projectId,
        useCaseId: 9,
        useCaseRunId,
        criterionKey: "C2",
        name: "CriterionFailed",
        message: "The cart keeps its items",
        stack: "Expected 2 items, found 0",
        at: w.dateTime.nowISOString(),
      });
    await fail(1);
    const row = await group(w, "The cart keeps its items");
    await later(w);
    await w.runs.passed({
      projectId: w.projectId,
      useCaseId: 9,
      criterionKey: "C2",
      at: w.dateTime.nowISOString(),
    });
    const resolved = await listed(w, row.id);
    expect(resolved.status).toBe("resolved");
    expect(resolved.resolvedAt).toBeTruthy();

    await later(w);
    await fail(2);
    const reopened = await listed(w, row.id);
    expect(reopened.status).toBe("open");
    expect(reopened.resolvedAt).toBeUndefined();
  });

  it("counts every failing run of a criterion at the same time, and reopens once (#Q6422)", async ({
    expect,
  }) => {
    const fail = (useCaseRunId: number) =>
      w.runs.failed({
        projectId: w.projectId,
        useCaseId: 7,
        useCaseRunId,
        criterionKey: "C1",
        name: "CriterionFailed",
        message: "The basket totals its lines",
        stack: "Expected 12, found 0",
        at: w.dateTime.nowISOString(),
      });
    await Promise.all([1, 2, 3, 4, 5].map(fail));
    const rows = await w.repos.errors.findMany({
      where: { projectId: { eq: w.projectId }, origin: { eq: "run" } },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].count).toBe(5);

    await w.runs.passed({
      projectId: w.projectId,
      useCaseId: 7,
      criterionKey: "C1",
      at: w.dateTime.nowISOString(),
    });
    await Promise.all([6, 7, 8].map(fail));
    const after = await w.repos.errors.getById(rows[0].id);
    expect(after.count).toBe(8);
    expect(after.status).toBe("open");
    const reopened = await w.repos.events.findMany({
      where: { projectErrorId: { eq: after.id } },
    });
    expect(reopened.filter((it) => it.kind === "run_reopened")).toHaveLength(1);
  });

  it("an uptime error resolved by a recovery carries the date, and loses it when the next outage reopens it", async ({
    expect,
  }) => {
    const monitorId = crypto.randomUUID();
    await outage(w, monitorId, "opened", w.dateTime.nowISOString());
    const [row] = await w.repos.errors.findMany({
      where: { name: { eq: "UptimeOutage" } },
    });
    await later(w);
    await outage(w, monitorId, "closed", w.dateTime.nowISOString());
    const resolved = await listed(w, row!.id);
    expect(resolved.status).toBe("resolved");
    expect(resolved.resolvedAt).toBeTruthy();

    await later(w);
    await outage(w, monitorId, "opened", w.dateTime.nowISOString());
    const reopened = await listed(w, row!.id);
    expect(reopened.status).toBe("open");
    expect(reopened.resolvedAt).toBeUndefined();
  });
});
