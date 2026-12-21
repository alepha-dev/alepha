import {
  ProjectController,
  ProjectDashboardCardService,
  ProjectDashboardController,
} from "@lore/core/api";
import type { DashboardStreamEvent } from "@lore/core/schemas";
import { createPresetRanks } from "@lore/core/testing";
import { Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaEmail } from "alepha/email";
import { AlephaOrm } from "alepha/orm";
import {
  AlephaSecurity,
  JwtProvider,
  SecurityProvider,
  type UserAccountToken,
} from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import { bootLore } from "./fixtures/bootLore.ts";
import {
  createTestQuest,
  TestEntityRepositories,
} from "./fixtures/entities.ts";

const token = (id: string): UserAccountToken => ({ id, roles: ["user"] });

/**
 * The project board's layout read and its value stream (#Q5144), through the
 * real controller so the `project:read` gate runs on both.
 */
describe("project dashboard stream route", () => {
  let alepha: Alepha;
  let repos: TestEntityRepositories;
  let board: ProjectDashboardController;
  let owner: UserAccountToken;
  let projectId: number;

  beforeEach(async () => {
    alepha = Alepha.create({
      env: { SERVER_PORT: 0, DATABASE_URL: ":memory:" },
    });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    bootLore(alepha);
    repos = alepha.inject(TestEntityRepositories);
    await alepha.start();
    board = alepha.inject(ProjectDashboardController);

    owner = token(crypto.randomUUID());
    await repos.users.create({ id: owner.id });
    const created = await alepha
      .inject(ProjectController)
      .createProject.fetch(
        { body: { title: `Stream ${crypto.randomUUID().slice(0, 8)}` } },
        { user: owner },
      );
    projectId = created.data.id;
    await createPresetRanks(alepha, projectId);

    // Something for the computed board to show: a held quest.
    const project = await repos.projects.getOne({
      where: { id: { eq: projectId } },
    });
    await createTestQuest(alepha, project, {
      heldAt: alepha.inject(DateTimeProvider).nowISOString(),
    });
  });

  afterEach(async () => {
    await alepha.stop();
  });

  /**
   * The bearer token the action helper mints for `{ user }`: a `$sse` fetch
   * has no such option, so the spec sends the header itself.
   */
  const bearer = async (user: UserAccountToken) => {
    const jwt = alepha.inject(JwtProvider);
    const realm = alepha.inject(SecurityProvider).getRealms()[0]?.name;
    const signed = await jwt.create(
      { sub: user.id, roles: user.roles, aud: realm },
      realm,
      { header: { typ: jwt.accessTokenTyp } },
    );
    return { authorization: `Bearer ${signed}` };
  };

  const stream = async (dashboard?: string, user: UserAccountToken = owner) => {
    const response = await board.streamProjectDashboardValues.fetch({
      params: { projectId },
      query: { dashboard },
      headers: await bearer(user),
    } as never);
    const events: DashboardStreamEvent[] = [];
    let cut = false;
    if (response.status === 200) {
      // A handler that throws once the stream is open has its connection
      // cut: the iteration throws, after the events sent so far.
      try {
        for await (const event of response) events.push(event);
      } catch {
        cut = true;
      }
    }
    return { status: response.status, events, cut };
  };

  const load = async (values?: "false") =>
    (
      await board.getProjectDashboard.fetch(
        { params: { projectId }, query: { values } },
        { user: owner },
      )
    ).data;

  // Stored directly: the add action would keep the computed board's tiles
  // beside it (#Q5930), and these read a board of their own cards alone.
  const addCard = (metric: string) =>
    alepha.inject(ProjectDashboardCardService).add(projectId, undefined, {
      metric,
      scope: { kind: "projects", projectIds: [projectId] },
    });

  describe("the layout", () => {
    it("answers a computed board with no card and no value", async ({
      expect,
    }) => {
      const layout = await load("false");

      expect(layout.computed).toBe(true);
      expect(layout.cards).toEqual([]);
      expect(layout.values).toEqual([]);
      expect(layout.dashboard.first).toBe(true);
    });

    it("answers a stored board's cards with no value", async ({ expect }) => {
      await addCard("activeQuests");

      const layout = await load("false");

      expect(layout.computed).toBe(false);
      expect(layout.cards.map((card) => card.metric)).toEqual(["activeQuests"]);
      expect(layout.values).toEqual([]);
    });

    it("still answers the values when not told otherwise", async ({
      expect,
    }) => {
      await addCard("activeQuests");

      const full = await load();

      expect(full.values).toHaveLength(1);
      expect(full.values[0]!.ok).toBe(true);
    });
  });

  describe("the stream", () => {
    it("sends a stored board's values, then done", async ({ expect }) => {
      await addCard("activeQuests");
      await addCard("heldQuests");
      const { cards } = await load("false");

      const { status, events } = await stream();

      expect(status).toBe(200);
      expect(events.at(-1)?.type).toBe("done");
      expect(events.at(-1)?.refreshedAt).toBeTypeOf("string");
      const values = events.flatMap((event) => event.values ?? []);
      const ascending = (a: number, b: number) => a - b;
      expect(values.map((value) => value.cardId).sort(ascending)).toEqual(
        cards.map((card) => card.id).sort(ascending),
      );
      expect(events.slice(0, -1).every((it) => it.type === "values")).toBe(
        true,
      );
    });

    it("sends a computed board's slots, its decisions, then done: the board the full read answers", async ({
      expect,
    }) => {
      const full = await load();

      const { events } = await stream();

      expect(events[0]?.type).toBe("slots");
      expect(events.at(-1)?.type).toBe("done");
      const decisions = events.flatMap((event) => event.decisions ?? []);
      const slots = events[0]!.slots!;
      expect(decisions.map((it) => it.slot).sort()).toEqual([...slots].sort());
      const kept = slots.flatMap((slot) => {
        const decision = decisions.find((it) => it.slot === slot)!;
        return decision.card ? [decision.card.metric] : [];
      });
      expect(kept).toEqual(full.cards.map((card) => card.metric));
    });

    it("refuses a reader who is not a member", async ({ expect }) => {
      const stranger = token(crypto.randomUUID());
      await repos.users.create({ id: stranger.id });

      const { status, events } = await stream(undefined, stranger);

      expect([403, 404]).toContain(status);
      expect(events).toEqual([]);
    });

    // The layout read answers this slug with a 404 first, so the page never
    // opens its stream: here it only has to fail rather than send a board.
    // `$sse` sends its 200 once the handler starts, so the board's 404 is a
    // refused request only when it is thrown before the headers leave, as on
    // SQLite in memory; on Postgres the read is slower and the open stream is
    // cut instead (#Q5345). Either is a failure.
    it("sends no board for a dashboard slug the project does not have", async ({
      expect,
    }) => {
      const { status, events, cut } = await stream("no-such-board");

      expect(status !== 200 || cut).toBe(true);
      expect(events).toEqual([]);
    });
  });
});
