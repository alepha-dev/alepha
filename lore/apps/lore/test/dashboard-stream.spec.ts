import {
  type DashboardMetricResolver,
  DashboardMetricRegistry,
  type DashboardSlotDecision,
  DashboardSlotRegistry,
} from "@lore/core/api";
import type { DashboardCardValue, Project } from "@lore/core/schemas";
import { Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { AlephaOrm } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import { bootLore } from "./fixtures/bootLore.ts";
import {
  createTestMember,
  createTestProject,
  TestEntityRepositories,
} from "./fixtures/entities.ts";

type DashboardCardResource = Parameters<
  DashboardMetricRegistry["resolveForProject"]
>[0][number];

/**
 * A promise the spec settles by hand: a metric that waits on one is a slow
 * metric for exactly as long as the spec says.
 */
const deferred = () => {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
};

/**
 * Lets a spec hold one metric's resolver until it opens a gate, or make it
 * throw.
 */
class GatedRegistry extends DashboardMetricRegistry {
  public readonly gates = new Map<string, Promise<void>>();
  public readonly broken = new Set<string>();

  protected override resolvers(): Map<string, DashboardMetricResolver> {
    const real = super.resolvers();
    const gated = new Map(real);
    for (const [metric, resolver] of real) {
      gated.set(metric, {
        metric,
        checkFilters: resolver.checkFilters?.bind(resolver),
        resolveAll: async (cards) => {
          await this.gates.get(metric);
          if (this.broken.has(metric)) {
            throw new Error(`${metric} is broken (spec)`);
          }
          return resolver.resolveAll(cards);
        },
      } as DashboardMetricResolver);
    }
    return gated;
  }
}

/**
 * The dashboard streams each tile's value as its metric resolves (#Q5144):
 * one slow metric no longer holds the page.
 */
describe("dashboard stream", () => {
  let alepha: Alepha;
  let registry: GatedRegistry;
  let project: Project;
  let user: UserAccountToken;

  beforeEach(async () => {
    alepha = Alepha.create({
      env: { LOG_LEVEL: "error", DATABASE_URL: ":memory:" },
    });
    alepha.with({ provide: DashboardMetricRegistry, use: GatedRegistry });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    bootLore(alepha);
    alepha.inject(TestEntityRepositories);
    await alepha.start();
    registry = alepha.inject(DashboardMetricRegistry) as GatedRegistry;
    project = await createTestProject(alepha, {
      capabilities: [{ key: "plan" }],
    });
    await createTestMember(alepha, project, project.createdBy!);
    user = { id: project.createdBy!, roles: ["user"] };
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const card = (id: number, metric: string): DashboardCardResource =>
    ({
      id,
      metric,
      scope: { kind: "projects", projectIds: [project.id] },
      filters: {},
      size: 1,
      height: 1,
      position: id,
    }) as DashboardCardResource;

  describe("the registry", () => {
    it("reports each metric group as it resolves, a slow one last", async ({
      expect,
    }) => {
      const slow = deferred();
      registry.gates.set("heldQuests", slow.promise);
      const heard: DashboardCardValue[][] = [];
      const cards = [card(1, "heldQuests"), card(2, "activeQuests")];

      const done = registry.resolveForProject(
        cards,
        user,
        project,
        undefined,
        undefined,
        undefined,
        (values) => heard.push(values),
      );
      await expect.poll(() => heard.length).toBe(1);

      expect(heard[0]!.map((value) => value.cardId)).toEqual([2]);
      expect(heard[0]![0]!.ok).toBe(true);

      slow.open();
      const values = await done;

      expect(heard.map((it) => it.map((value) => value.cardId))).toEqual([
        [2],
        [1],
      ]);
      expect(values.map((value) => value.cardId)).toEqual([1, 2]);
    });

    it("reports a group that throws as failed, and still answers", async ({
      expect,
    }) => {
      registry.broken.add("heldQuests");
      const heard: DashboardCardValue[] = [];

      const values = await registry.resolveForProject(
        [card(1, "heldQuests"), card(2, "activeQuests")],
        user,
        project,
        undefined,
        undefined,
        undefined,
        (it) => heard.push(...it),
      );

      expect(heard.find((value) => value.cardId === 1)?.ok).toBe(false);
      expect(heard.find((value) => value.cardId === 2)?.ok).toBe(true);
      expect(values.map((value) => value.ok)).toEqual([false, true]);
    });

    it("reports what needs no resolver first", async ({ expect }) => {
      const slow = deferred();
      registry.gates.set("activeQuests", slow.promise);
      const heard: number[][] = [];

      const done = registry.resolveForProject(
        [card(1, "noSuchMetric"), card(2, "activeQuests")],
        user,
        project,
        undefined,
        undefined,
        undefined,
        (values) => heard.push(values.map((value) => value.cardId)),
      );
      await expect.poll(() => heard.length).toBe(1);

      expect(heard).toEqual([[1]]);

      slow.open();
      await done;
      expect(heard).toEqual([[1], [2]]);
    });
  });

  describe("the computed board", () => {
    let slots: DashboardSlotRegistry;
    let planned: Project;

    beforeEach(async () => {
      slots = alepha.inject(DashboardSlotRegistry);
      const on = (keys: string[]) =>
        Object.fromEntries(keys.map((key) => [key, true]));
      planned = await createTestProject(alepha, {
        capabilities: [
          { key: "plan", options: on(["epics", "releases", "feedback"]) },
          { key: "remember" },
        ],
      });
      await createTestMember(alepha, planned, user.id);
    });

    /**
     * Compute the board with a listener that records every slot told final,
     * in the order it was told.
     */
    const listen = () => {
      const listed: string[][] = [];
      const decided: DashboardSlotDecision[] = [];
      const done = slots.compute(planned, user, undefined, {
        listener: {
          slots: (it) => listed.push([...it]),
          decided: (it) => decided.push(...it),
        },
      });
      return { listed, decided, done };
    };

    it("tells a later slot final before a slow earlier one, when they share no metric", async ({
      expect,
    }) => {
      const slow = deferred();
      registry.gates.set("releaseOutlook", slow.promise);

      const { listed, decided, done } = listen();
      await expect.poll(() => decided.map((it) => it.slot)).toContain("flow");

      expect(listed[0]).toContain("headline");
      expect(decided.map((it) => it.slot)).not.toContain("headline");

      slow.open();
      await done;
      expect(decided.map((it) => it.slot)).toContain("headline");
    });

    it("holds a later slot whose metric an earlier slot may still take", async ({
      expect,
    }) => {
      const slow = deferred();
      registry.gates.set("releaseOutlook", slow.promise);

      const { decided, done } = listen();
      await expect.poll(() => decided.map((it) => it.slot)).toContain("flow");

      // `plan` walks epicsInFlight and releasesToPublish, which headline
      // may still take.
      expect(decided.map((it) => it.slot)).not.toContain("plan");

      slow.open();
      await done;
      expect(decided.map((it) => it.slot)).toContain("plan");
    });

    it("launches no resolve once the reader has left", async ({ expect }) => {
      const slow = deferred();
      registry.gates.set("releaseOutlook", slow.promise);
      const left = new AbortController();
      const asked: string[] = [];
      const real = registry.resolveForProject.bind(registry);
      registry.resolveForProject = (async (...args) => {
        asked.push(...args[0].map((it) => it.metric));
        return real(...args);
      }) as typeof registry.resolveForProject;

      const done = slots.compute(planned, user, undefined, {
        signal: left.signal,
      });
      await expect.poll(() => asked.length).toBeGreaterThan(0);
      left.abort();
      const before = asked.length;
      slow.open();
      await done;

      // `releaseOutlook` answering would have launched headline's next
      // candidate: nothing is asked for once the reader is gone.
      expect(asked.length).toBe(before);
    });

    it("tells every listed slot once, and the same board compute returns", async ({
      expect,
    }) => {
      const { listed, decided, done } = listen();
      const board = await done;

      const told = decided.map((it) => it.slot);
      expect(new Set(told).size).toBe(told.length);
      expect([...told].sort()).toEqual([...listed[0]!].sort());
      const kept = listed[0]!.flatMap((slot) => {
        const decision = decided.find((it) => it.slot === slot)!;
        return decision.card ? [decision] : [];
      });
      expect(kept.map((it) => it.card!.id)).toEqual(
        board.cards.map((card) => card.id),
      );
      expect(kept.map((it) => it.value)).toEqual(board.values);
    });
  });
});
