import { Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { AlephaOrm } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { AlephaSecurity, currentUserAtom } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  LorePlanApi,
  QuestController,
  ReleaseController,
} from "../src/api/index.ts";
import { LorePlanMcp, QuestTools, ReleaseTools } from "../src/mcp/index.ts";
import {
  createTestEpic,
  createTestProject,
  createTestQuest,
  WorkTestEntities,
} from "../src/testing/index.ts";

/**
 * `releases.dependsOn` (#Q6321): what it refuses on write, and what it holds
 * back. A quest of a release is not accepted while the release it depends on
 * is not PUBLISHED; the quest's own release counts before its epic's.
 */
describe("a release that depends on another", () => {
  let alepha: Alepha;
  let releases: ReleaseController;
  let quests: QuestController;
  let repos: WorkTestEntities;
  let project: Awaited<ReturnType<typeof createTestProject>>;
  let user: UserAccountToken;

  beforeEach(async () => {
    alepha = Alepha.create({
      env: { LOG_LEVEL: "error", DATABASE_URL: ":memory:" },
    });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    alepha.with(LorePlanApi);
    alepha.with(LorePlanMcp);
    repos = alepha.inject(WorkTestEntities);
    releases = alepha.inject(ReleaseController);
    quests = alepha.inject(QuestController);
    await alepha.start();
    project = await createTestProject(alepha);
    user = { id: project.createdBy, roles: ["user"] };
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const create = (tag: string, dependsOn?: number) =>
    releases.createRelease(
      { params: { projectId: project.id }, body: { tag, dependsOn } },
      { user },
    );
  const link = (id: number, dependsOn: number | null) =>
    releases.updateRelease({ params: { id }, body: { dependsOn } }, { user });
  const publish = (id: number) =>
    releases.publishRelease({ params: { id }, body: {} }, { user });
  const accept = (id: number) =>
    quests.acceptQuest({ params: { id }, query: {} }, { user });
  const read = async (id: number) => (await repos.releases.findById(id))!;

  /**
   * `1.2.0` depends on `1.1.0`, both open.
   */
  const chain = async () => {
    const first = await create("1.1.0");
    const second = await create("1.2.0", first.id);
    return { first, second };
  };

  const REFUSED = "release 1.2.0 depends on 1.1.0, which is not published";

  describe("what it stores", () => {
    it("takes a predecessor on create and on update, and null clears it", async ({
      expect,
    }) => {
      const { first, second } = await chain();
      expect(second.dependsOn).toBe(first.id);

      await link(second.id, null);
      expect((await read(second.id)).dependsOn).toBeUndefined();
      await link(second.id, first.id);
      expect((await read(second.id)).dependsOn).toBe(first.id);

      // An edit that says nothing of it leaves it alone.
      await releases.updateRelease(
        { params: { id: second.id }, body: { title: "Next" } },
        { user },
      );
      expect((await read(second.id)).dependsOn).toBe(first.id);
    });

    it("refuses itself and a loop, at any distance", async ({ expect }) => {
      const { first, second } = await chain();
      const third = await create("1.3.0", second.id);

      await expect(link(first.id, first.id)).rejects.toThrow(
        "A release cannot depend on itself",
      );
      await expect(link(first.id, second.id)).rejects.toThrow(
        "depend on itself through another release",
      );
      await expect(link(first.id, third.id)).rejects.toThrow(
        "depend on itself through another release",
      );
      expect((await read(first.id)).dependsOn).toBeUndefined();
    });

    it("refuses a release of another project, and one that does not exist", async ({
      expect,
    }) => {
      const other = await createTestProject(alepha);
      const foreign = await repos.releases.create({
        projectId: other.id,
        number: 1,
        tag: "9.0.0",
        title: "9.0.0",
      });
      const mine = await create("1.0.0");

      await expect(link(mine.id, foreign.id)).rejects.toThrow(
        "dependsOn release not found in this project",
      );
      await expect(create("1.1.0", 99_999)).rejects.toThrow(
        "dependsOn release not found in this project",
      );
    });

    it("is cleared when the predecessor is deleted, which frees the quests", async ({
      expect,
    }) => {
      const { first, second } = await chain();
      const quest = await createTestQuest(alepha, project, {
        releaseId: second.id,
      });

      await releases.deleteRelease({ params: { id: first.id } }, { user });

      expect((await read(second.id)).dependsOn).toBeUndefined();
      expect((await accept(quest.id)).metadata.status).toBe("in_progress");
    });
  });

  describe("what it holds back", () => {
    it("refuses the accept, naming both releases, until the predecessor is published", async ({
      expect,
    }) => {
      const { first, second } = await chain();
      const quest = await createTestQuest(alepha, project, {
        releaseId: second.id,
      });

      await expect(accept(quest.id)).rejects.toThrow(
        `Cannot accept quest #Q${quest.shortId}: ${REFUSED}.`,
      );
      expect(
        (await repos.quests.findById(quest.id))!.acceptedAt,
      ).toBeUndefined();

      await publish(first.id);

      expect((await accept(quest.id)).metadata.status).toBe("in_progress");
    });

    it("waits for the publication, not for the predecessor's quests to end", async ({
      expect,
    }) => {
      const { first, second } = await chain();
      await createTestQuest(alepha, project, {
        releaseId: first.id,
        completedAt: new Date().toISOString(),
      });
      const quest = await createTestQuest(alepha, project, {
        releaseId: second.id,
      });

      await expect(accept(quest.id)).rejects.toThrow(REFUSED);
    });

    it("leaves alone a release without a predecessor, and a quest in none", async ({
      expect,
    }) => {
      const { first } = await chain();
      // A higher version, linked to nothing: nothing is inferred.
      const free = await create("2.0.0");
      for (const releaseId of [first.id, free.id, undefined]) {
        const quest = await createTestQuest(alepha, project, { releaseId });
        expect((await accept(quest.id)).metadata.status).toBe("in_progress");
      }
    });

    it("reads the direct predecessor alone", async ({ expect }) => {
      const { first, second } = await chain();
      const third = await create("1.3.0", second.id);
      const quest = await createTestQuest(alepha, project, {
        releaseId: third.id,
      });

      // 1.2.0 published ahead of 1.1.0: 1.3.0 depends on 1.2.0 only.
      await publish(second.id);
      expect((await read(first.id)).releasedAt).toBeUndefined();
      expect((await accept(quest.id)).metadata.status).toBe("in_progress");
    });

    it("lets a quest's own release win over its epic's, and follows the epic's otherwise", async ({
      expect,
    }) => {
      const { first, second } = await chain();
      const held = await createTestEpic(alepha, project, {
        status: "in_progress",
        releaseId: second.id,
      });
      const open = await createTestEpic(alepha, project, {
        status: "in_progress",
        releaseId: first.id,
      });
      const follows = await createTestQuest(alepha, project, {
        epicId: held.id,
      });
      const early = await createTestQuest(alepha, project, {
        epicId: held.id,
        releaseId: first.id,
      });
      const late = await createTestQuest(alepha, project, {
        epicId: open.id,
        releaseId: second.id,
      });

      await expect(accept(follows.id)).rejects.toThrow(REFUSED);
      await expect(accept(late.id)).rejects.toThrow(REFUSED);
      expect((await accept(early.id)).metadata.status).toBe("in_progress");
    });

    it("does not start a ready epic on a refused accept", async ({
      expect,
    }) => {
      const { second } = await chain();
      const epic = await createTestEpic(alepha, project, {
        status: "ready",
        releaseId: second.id,
      });
      const quest = await createTestQuest(alepha, project, { epicId: epic.id });

      await expect(accept(quest.id)).rejects.toThrow(REFUSED);
      expect((await repos.epics.findById(epic.id))!.status).toBe("ready");
    });

    it("lets work in progress go on, and refuses to complete a quest nobody accepted", async ({
      expect,
    }) => {
      const first = await create("1.1.0");
      const second = await create("1.2.0");
      const started = await createTestQuest(alepha, project, {
        releaseId: second.id,
      });
      const waiting = await createTestQuest(alepha, project, {
        releaseId: second.id,
      });
      await accept(started.id);
      await link(second.id, first.id);

      const complete = (id: number) =>
        quests.completeQuest({ params: { id }, body: {} }, { user });
      await expect(complete(waiting.id)).rejects.toThrow();
      expect(
        (await repos.quests.findById(waiting.id))!.completedAt,
      ).toBeUndefined();
      expect((await complete(started.id)).completedAt).toBeDefined();
    });

    it("still lets a waiting quest be assigned, edited, held and shelved", async ({
      expect,
    }) => {
      const { second } = await chain();
      const make = () =>
        createTestQuest(alepha, project, { releaseId: second.id });
      const assigned = await quests.assignQuest(
        { params: { id: (await make()).id }, body: { userId: user.id } },
        { user },
      );
      expect(assigned.acceptedBy).toBe(user.id);
      expect(assigned.metadata.status).toBe("todo");
      const edited = await quests.updateQuestById(
        { params: { id: (await make()).id }, body: { title: "Edited" } },
        { user },
      );
      expect(edited.title).toBe("Edited");
      const held = await quests.holdQuest(
        { params: { id: (await make()).id }, body: { reason: "Later" } },
        { user },
      );
      expect(held.metadata.status).toBe("on_hold");
      const shelved = await quests.shelveQuest(
        { params: { id: (await make()).id } },
        { user },
      );
      expect(shelved.metadata.status).toBe("shelved");
    });
  });

  describe("an epic that starts without a release", () => {
    it("takes the default, unless that one waits for another", async ({
      expect,
    }) => {
      const { first, second } = await chain();
      await releases.setDefaultRelease(
        { params: { projectId: project.id }, body: { releaseId: second.id } },
        { user },
      );
      const start = async () => {
        const epic = await createTestEpic(alepha, project, { status: "ready" });
        const one = await createTestQuest(alepha, project, { epicId: epic.id });
        const two = await createTestQuest(alepha, project, { epicId: epic.id });
        await accept(one.id);
        // Never held back halfway: the second quest starts too.
        await accept(two.id);
        return (await repos.epics.findById(epic.id))!;
      };

      expect((await start()).releaseId).toBeUndefined();
      await publish(first.id);
      expect((await start()).releaseId).toBe(second.id);
    });
  });

  describe("what a reader sees", () => {
    it("names the release a quest waits for, on the list and on the quest, until it starts or the wait ends", async ({
      expect,
    }) => {
      const { first, second } = await chain();
      const epic = await createTestEpic(alepha, project, {
        status: "ready",
        releaseId: second.id,
      });
      const waiting = await createTestQuest(alepha, project, {
        epicId: epic.id,
      });
      const free = await createTestQuest(alepha, project);
      const waits = async () =>
        (
          await quests.getQuests(
            { params: { projectId: project.id }, query: {} },
            { user },
          )
        ).content.map((it) => [it.id, it.metadata.waitsForRelease]);

      const wait = { release: "1.2.0", predecessor: "1.1.0" };
      expect(await waits()).toEqual(
        expect.arrayContaining([
          [waiting.id, wait],
          [free.id, undefined],
        ]),
      );
      const one = await quests.getQuestById(
        { params: { id: waiting.id } },
        { user },
      );
      expect(one.metadata.waitsForRelease).toEqual(wait);

      await publish(first.id);
      expect(await waits()).toEqual(
        expect.arrayContaining([[waiting.id, undefined]]),
      );
    });
  });

  describe("over MCP", () => {
    const call = <R>(run: () => Promise<R> | R): Promise<R> =>
      alepha.context.run(async () => {
        alepha.store.set(currentUserAtom, user);
        return await run();
      });

    it("sets, shows and clears the predecessor by tag", async ({ expect }) => {
      const tools = alepha.inject(ReleaseTools);
      const scope = { project: project.id };
      const first = await call(() =>
        tools.release_create.execute({ ...scope, tag: "1.1.0" }),
      );
      expect(first).not.toHaveProperty("dependsOn_tag", expect.anything());
      const second = await call(() =>
        tools.release_create.execute({
          ...scope,
          tag: "1.2.0",
          dependsOn_tag: "1.1.0",
        }),
      );
      expect(second.dependsOn_tag).toBe("1.1.0");
      expect(second.dependsOn_releasedAt).toBeUndefined();

      const cleared = await call(() =>
        tools.release_update.execute({
          ...scope,
          tag: "1.2.0",
          dependsOn_tag: "",
        }),
      );
      expect(cleared.dependsOn_tag).toBeUndefined();
      await expect(
        call(() =>
          tools.release_update.execute({
            ...scope,
            tag: "1.2.0",
            dependsOn_tag: "7.7.7",
          }),
        ),
      ).rejects.toThrow("Release '7.7.7' not found in this project");

      await call(() =>
        tools.release_update.execute({
          ...scope,
          tag: "1.2.0",
          dependsOn_tag: "1.1.0",
        }),
      );
      await call(() =>
        tools.release_publish.execute({ ...scope, tag: "1.1.0" }),
      );
      const listed = await call(() => tools.release_list.execute(scope));
      const row = listed.releases.find((it) => it.tag === "1.2.0")!;
      expect(row.dependsOn_tag).toBe("1.1.0");
      expect(row.dependsOn_releasedAt).toBeDefined();
      const got = await call(() =>
        tools.release_get.execute({ ...scope, tag: "1.2.0" }),
      );
      expect(got.dependsOn_tag).toBe("1.1.0");
    });

    it("carries waitsForRelease on quest_list and quest_get, and refuses quest_accept", async ({
      expect,
    }) => {
      const { second } = await chain();
      const quest = await createTestQuest(alepha, project, {
        releaseId: second.id,
      });
      const tools = alepha.inject(QuestTools);
      const scope = { project: project.id };
      const wait = { release: "1.2.0", predecessor: "1.1.0" };

      const listed = await call(() =>
        tools.quest_list.execute({ ...scope, status: "todo" }),
      );
      expect(listed.quests[0].waitsForRelease).toEqual(wait);
      const got = await call(() =>
        tools.quest_get.execute({ ...scope, shortId: quest.shortId }),
      );
      expect(got.waitsForRelease).toEqual(wait);
      await expect(
        call(() =>
          tools.quest_accept.execute({ ...scope, shortId: quest.shortId }),
        ),
      ).rejects.toThrow(REFUSED);
    });
  });
});
