import { Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity, type UserAccountToken } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { describe, expect, it } from "vitest";

import {
  LoreShipApi,
  ProjectErrorController,
  SigilIngestService,
} from "../src/api/index.ts";
import { type Sigil, sigils } from "../src/schemas/index.ts";
import { createTestProject, DeployTestEntities } from "../src/testing/index.ts";

// #Q5314: a runtime rule violation is an error group of its own kind, set
// apart from a crash by its `violation`, in the inbox, its page and its list.

class Repos {
  sigils = $repository(sigils);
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
  await alepha.start();
  const created = await entities.users.create({});
  const owner: UserAccountToken = { id: created.id, roles: ["user"] };
  const project = await createTestProject(alepha, { createdBy: owner.id });
  const sigil: Sigil = await repos.sigils.create({
    projectId: project.id,
    name: "acme/production",
    tokenHash: "hash-violation",
    tokenPrefix: "sg_viol",
    kinds: ["errors"],
  });
  await alepha.inject(SigilIngestService).absorb(sigil, {
    errors: [
      {
        name: "RuntimeViolation: db.repeated-query",
        message: "12 queries over the limit of 10 queries",
        stack: "Error\n    at list (projects.ts:40:7)",
        sourceUrl: "rule:db.repeated-query GET /api/projects",
        origin: "server",
        action: "db.repeated-query GET /api/projects select tasks",
        route: "GET /api/projects",
        violation: {
          rule: "db.repeated-query",
          measured: 12,
          limit: 10,
          unit: "queries",
          coldStart: true,
        },
      },
      {
        name: "TypeError",
        message: "Cannot read properties of undefined",
        stack: "TypeError: boom\n    at cart (app.js:12:3)",
        sourceUrl: "/api/cart",
        origin: "server",
      },
    ],
  } as never);
  return {
    owner,
    projectId: project.id,
    sigil,
    ingest: alepha.inject(SigilIngestService),
    errors: alepha.inject(ProjectErrorController),
  };
};

describe("runtime rule violations in the errors inbox", () => {
  it("lists crashes, violations, or both", async () => {
    const w = await setup();
    const list = async (type?: "crash" | "violation") =>
      (
        await w.errors.listProjectErrors.run(
          { params: { projectId: w.projectId }, query: { type } },
          { user: w.owner },
        )
      ).items.map((item) => item.name);

    expect((await list()).sort()).toEqual([
      "RuntimeViolation: db.repeated-query",
      "TypeError",
    ]);
    expect(await list("violation")).toEqual([
      "RuntimeViolation: db.repeated-query",
    ]);
    expect(await list("crash")).toEqual(["TypeError"]);
  });

  it("returns the violation with the error", async () => {
    const w = await setup();
    const { items } = await w.errors.listProjectErrors.run(
      { params: { projectId: w.projectId }, query: { type: "violation" } },
      { user: w.owner },
    );
    const detail = await w.errors.getProjectError.run(
      { params: { projectId: w.projectId, errorId: items[0].id } },
      { user: w.owner },
    );
    expect(detail.error.violation).toEqual({
      rule: "db.repeated-query",
      measured: 12,
      limit: 10,
      unit: "queries",
      coldStart: true,
    });
  });

  it("preserves numeric process.heap-growth context through sink re-scrubbing (#Q5688)", async () => {
    const w = await setup();
    await w.ingest.absorb(w.sigil, {
      errors: [
        {
          name: "RuntimeViolation: process.heap-growth",
          message:
            "72.7 MB over the limit of 64 MB (heap 110 -> 183 MB, RSS 312 MB, 5 windows)",
          stack: "none",
          sourceUrl: "rule:process.heap-growth",
          origin: "server",
          action: "process.heap-growth heap",
          context: {
            startHeapMb: "110",
            endHeapMb: "183",
            rssMb: "312",
            windows: "5",
            secret: "dropped",
          },
          violation: {
            rule: "process.heap-growth",
            measured: 72.7,
            limit: 64,
            unit: "MB",
            coldStart: false,
          },
        },
      ],
    } as never);

    const { items } = await w.errors.listProjectErrors.run(
      { params: { projectId: w.projectId }, query: { type: "violation" } },
      { user: w.owner },
    );
    const heap = items.find(
      (item) => item.name === "RuntimeViolation: process.heap-growth",
    );
    expect(heap).toBeDefined();
    const detail = await w.errors.getProjectError.run(
      { params: { projectId: w.projectId, errorId: heap!.id } },
      { user: w.owner },
    );
    expect(detail.error.context).toEqual({
      startHeapMb: "110",
      endHeapMb: "183",
      rssMb: "312",
      windows: "5",
    });
  });
});
