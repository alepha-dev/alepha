import { ProjectController } from "@lore/core/api";
import { TripCounter } from "@lore/core/testing";
import {
  EpicController,
  FeedbackController,
  QuestController,
} from "@lore/plan/api";
import { Alepha } from "alepha";
import { AlephaApiUsers, UserService } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { AlephaMcp } from "alepha/mcp";
import { AlephaOrm } from "alepha/orm";
import { CronProvider } from "alepha/scheduler";
import {
  AlephaSecurity,
  ResourceGateMemoProvider,
  currentUserAtom,
} from "alepha/security";
import { AlephaServer } from "alepha/server";
import { AlephaFake } from "alepha/testing/faker";
import { describe, it } from "vitest";

import { bootLore } from "./fixtures/bootLore.ts";
import { ManualCronProvider } from "./fixtures/ManualCronProvider.ts";

/**
 * The floor every project-scoped action pays before its own query (#Q5154):
 * the project gate's chain of SEQUENTIAL reads. On D1 each costs a trip, and
 * the trivial counts of a project's batch measured 130-170 ms on
 * lore.alepha.app where `countInbox`, which no project gate guards, took
 * 21-31 ms.
 *
 * The chain is the project row (cached 30 s), the caller's membership (never
 * cached: it is the grant), the organization's rank definitions (cached
 * 30 s), then the query. The rank definitions depend on the organization
 * alone, so they are read beside the membership, not after it; and one
 * batch shares the membership read across every action in it.
 */
const setup = async () => {
  const alepha = Alepha.create({
    env: { LOG_LEVEL: "error", SERVER_PORT: 0, DATABASE_URL: ":memory:" },
  });
  alepha.with({ provide: CronProvider, use: ManualCronProvider });
  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with(AlephaFake);
  alepha.with(AlephaMcp);
  bootLore(alepha, ["api", "mcp"]);
  alepha.with(TripCounter);

  const trips = alepha.inject(TripCounter);
  const projectApi = alepha.inject(ProjectController);
  const quests = alepha.inject(QuestController) as any;
  const epics = alepha.inject(EpicController) as any;
  const feedback = alepha.inject(FeedbackController) as any;
  const users = alepha.inject(UserService);
  await alepha.start();
  trips.delayMs = 0;

  const owner = await users.createUser({ username: "owner" });

  // One request: one gate memo, as the HTTP layer seeds per request.
  const request = <R>(fn: () => Promise<R>) =>
    alepha.context.run(() => {
      alepha.store.set(currentUserAtom, {
        id: owner.id,
        roles: ["user"],
      } as never);
      alepha.context.set(
        ResourceGateMemoProvider.KEY,
        new Map<string, Promise<unknown>>(),
      );
      return fn();
    });

  const project: any = await request(() =>
    projectApi.createProject({ body: { title: "Floor" } } as any),
  );
  const p = { params: { projectId: project.id } };

  // Every statement now costs a trip. Longer than the MCP trip specs' 30 ms,
  // for the work off the event loop between two statements.
  trips.delayMs = 100;

  const measure = async (fn: () => Promise<unknown>) => {
    trips.reset();
    await request(fn);
    return { trips: trips.trips, chain: trips.chain };
  };

  return { alepha, measure, quests, epics, feedback, p };
};

describe("project gate: sequential trips before an action's query", () => {
  it("reads the rank definitions beside the membership, not after it", async ({
    expect,
  }) => {
    const ctx = await setup();

    // Rank definitions cold: they ride the membership's trip.
    const cold = await ctx.measure(() => ctx.quests.countOpenQuests(ctx.p));
    expect(cold.chain).toEqual([
      ["organization_members", "organization_ranks"],
      ["quests"],
    ]);

    // Warm: the membership, then the query.
    const warm = await ctx.measure(() => ctx.quests.countOpenQuests(ctx.p));
    expect(warm.chain).toEqual([["organization_members"], ["quests"]]);

    await ctx.alepha.stop();
  }, 60_000);

  it("shares one membership read across a batch's actions", async ({
    expect,
  }) => {
    const ctx = await setup();

    const batch = await ctx.measure(() =>
      Promise.all([
        ctx.quests.countOpenQuests(ctx.p),
        ctx.epics.getEpicRefs(ctx.p),
        ctx.feedback.countFeedback({
          ...ctx.p,
          query: { status: "pending" },
        }),
      ]),
    );
    expect(batch.trips).toBe(2);
    expect(batch.chain[0]).toEqual([
      "organization_members",
      "organization_ranks",
    ]);
    expect([...batch.chain[1]].sort()).toEqual(["epics", "feedback", "quests"]);

    await ctx.alepha.stop();
  }, 60_000);
});
