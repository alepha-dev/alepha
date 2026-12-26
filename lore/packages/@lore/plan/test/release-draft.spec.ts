import { ProjectMergeService } from "@lore/core/api";
import { Alepha } from "alepha";
import { AuditService } from "alepha/api/audits";
import { AlephaApiUsers } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaEmail } from "alepha/email";
import { AlephaOrm } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { AlephaSecurity, currentUserAtom } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  EpicController,
  LorePlanApi,
  QuestController,
  ReleaseController,
} from "../src/api/index.ts";
import { DefaultReleaseService } from "../src/api/services/DefaultReleaseService.ts";
import { ProjectReleasesReportService } from "../src/api/services/ProjectReleasesReportService.ts";
import {
  EpicTools,
  LorePlanMcp,
  QuestTools,
  ReleaseTools,
} from "../src/mcp/index.ts";
import {
  createTestEpic,
  createTestProject,
  createTestQuest,
  WorkTestEntities,
} from "../src/testing/index.ts";

const DAY = "2026-12-01T00:00:00.000Z";

/**
 * A draft release (`releases.draftAt`, #Q6382): it holds only draft epics and
 * quests, none of them can be marked ready or accepted by any path, it cannot
 * be published, and it opens when it becomes the default.
 */
describe("a draft release", () => {
  let alepha: Alepha;
  let releases: ReleaseController;
  let quests: QuestController;
  let epics: EpicController;
  let audits: AuditService;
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
    epics = alepha.inject(EpicController);
    audits = alepha.inject(AuditService);
    await alepha.start();
    project = await createTestProject(alepha);
    user = { id: project.createdBy, roles: ["user"] };
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const create = (tag: string, draft?: boolean) =>
    releases.createRelease(
      { params: { projectId: project.id }, body: { tag, draft } },
      { user },
    );
  const setDraft = (id: number, draft: boolean) =>
    releases.updateRelease({ params: { id }, body: { draft } }, { user });
  const setDefault = (releaseId: number | null) =>
    releases.setDefaultRelease(
      { params: { projectId: project.id }, body: { releaseId } },
      { user },
    );
  const publish = (id: number) =>
    releases.publishRelease({ params: { id }, body: {} }, { user });
  const createQuest = (
    body: { releaseId?: number; epicId?: number; draft?: boolean } = {},
  ) =>
    quests.createQuest(
      {
        body: {
          projectId: project.id,
          title: "A quest",
          area: "general",
          priority: "medium",
          ...body,
        },
      },
      { user },
    );
  const move = (id: number, releaseId: number | null) =>
    quests.updateQuestById({ params: { id }, body: { releaseId } }, { user });
  const moveEpic = (id: number, releaseId: number | null) =>
    epics.updateEpic({ params: { id }, body: { releaseId } }, { user });
  const accept = (id: number) =>
    quests.acceptQuest({ params: { id }, query: {} }, { user });
  const ready = (id: number) => quests.readyQuest({ params: { id } }, { user });
  const readyEpic = (id: number) =>
    epics.setEpicStatus(
      { params: { id }, body: { status: "ready" } },
      { user },
    );
  const release = async (id: number) => (await repos.releases.findById(id))!;
  const quest = async (id: number) => (await repos.quests.findById(id))!;
  const epic = async (id: number) => (await repos.epics.findById(id))!;
  const actionsOn = async (tag: string) =>
    (await audits.find({ type: "release", size: 50 })).content
      .filter((it) => it.resourceId === tag)
      .map((it) => ({
        action: it.action,
        reason: (it.metadata as { reason?: string } | undefined)?.reason,
      }));

  const HELD_BACK = "release 2.0.0 is a draft, open it first";
  const ONLY_DRAFTS = "that release is a draft and holds only drafts";

  describe("its state", () => {
    it("is created as a draft on request, and open otherwise", async ({
      expect,
    }) => {
      expect((await create("2.0.0", true)).draftAt).toBeDefined();
      expect((await create("1.0.0")).draftAt).toBeUndefined();
      expect((await create("1.1.0", false)).draftAt).toBeUndefined();
    });

    it("opens by hand and goes back to draft, each said in its activity", async ({
      expect,
    }) => {
      const it = await create("2.0.0", true);
      const inside = await createQuest({ releaseId: it.id });

      expect((await setDraft(it.id, false)).draftAt).toBeUndefined();
      // Opening readies nothing.
      expect((await quest(inside.id)).draftAt).toBeDefined();
      expect((await setDraft(it.id, true)).draftAt).toBeDefined();
      // The state it already has: nothing to say.
      await setDraft(it.id, true);

      const actions = (await actionsOn("2.0.0")).map((row) => row.action);
      expect(actions.toSorted()).toEqual(["create", "draft", "open"]);
    });

    it("keeps the state on an edit that says nothing of it", async ({
      expect,
    }) => {
      const it = await create("2.0.0", true);
      const edited = await releases.updateRelease(
        { params: { id: it.id }, body: { title: "Later" } },
        { user },
      );
      expect(edited.title).toBe("Later");
      expect(edited.draftAt).toBeDefined();
    });

    it("refuses to go back to draft while it is the default", async ({
      expect,
    }) => {
      const it = await create("2.0.0");
      await setDefault(it.id);
      await expect(setDraft(it.id, true)).rejects.toThrow(
        "Cannot put release 2.0.0 back to draft: it is the default release",
      );
      expect((await release(it.id)).draftAt).toBeUndefined();
    });

    it("names what is in the way of going back to draft", async ({
      expect,
    }) => {
      const it = await create("2.0.0");
      const started = await createTestEpic(alepha, project, {
        releaseId: it.id,
        status: "in_progress",
      });
      // Names no release: it ships with its epic, and is in the way too.
      const follower = await createTestQuest(alepha, project, {
        epicId: started.id,
        acceptedAt: DAY,
      });
      const todo = await createTestQuest(alepha, project, {
        releaseId: it.id,
      });
      const done = await createTestQuest(alepha, project, {
        releaseId: it.id,
        acceptedAt: DAY,
        completedAt: DAY,
      });
      await createTestQuest(alepha, project, {
        releaseId: it.id,
        draftAt: DAY,
      });

      await expect(setDraft(it.id, true)).rejects.toThrow(
        `it holds Epic #E${started.number} (in progress), quest #Q${follower.shortId} (started), quest #Q${todo.shortId} (to do), quest #Q${done.shortId} (completed).`,
      );
      expect((await release(it.id)).draftAt).toBeUndefined();
    });

    it("writes nothing of an edit whose way back to draft is refused", async ({
      expect,
    }) => {
      const it = await create("2.0.0");
      await createTestQuest(alepha, project, { releaseId: it.id });
      await expect(
        releases.updateRelease(
          { params: { id: it.id }, body: { title: "Later", draft: true } },
          { user },
        ),
      ).rejects.toThrow("back to draft");
      expect((await release(it.id)).title).toBe("2.0.0");
    });

    it("writes nothing of a state whose other edits are refused, and both otherwise", async ({
      expect,
    }) => {
      await create("1.0.0");
      const it = await create("2.0.0", true);
      const open = (tag: string) =>
        releases.updateRelease(
          { params: { id: it.id }, body: { tag, draft: false } },
          { user },
        );
      await expect(open("1.0.0")).rejects.toThrow();
      expect((await release(it.id)).draftAt).toBeDefined();
      expect((await actionsOn("2.0.0")).map((row) => row.action)).toEqual([
        "create",
      ]);

      const opened = await open("2.1.0");
      expect(opened.tag).toBe("2.1.0");
      expect(opened.draftAt).toBeUndefined();
    });

    it("cannot be published, and a published one is no draft", async ({
      expect,
    }) => {
      const it = await create("2.0.0", true);
      await expect(publish(it.id)).rejects.toThrow(
        `Cannot publish: ${HELD_BACK}.`,
      );
      expect((await release(it.id)).releasedAt).toBeUndefined();

      await setDraft(it.id, false);
      await publish(it.id);
      await expect(setDraft(it.id, true)).rejects.toThrow("published");
    });
  });

  describe("what goes in it", () => {
    it("makes a quest created in it a draft, asked or not", async ({
      expect,
    }) => {
      const it = await create("2.0.0", true);
      expect((await createQuest({ releaseId: it.id })).metadata.status).toBe(
        "draft",
      );
      const open = await create("1.0.0");
      expect((await createQuest({ releaseId: open.id })).metadata.status).toBe(
        "todo",
      );
    });

    it("turns a to-do quest moved in into a draft, and says so on the quest", async ({
      expect,
    }) => {
      const it = await create("2.0.0", true);
      const loose = await createQuest();

      expect((await move(loose.id, it.id)).metadata.status).toBe("draft");
      expect((await quest(loose.id)).history.map((h) => h.action)).toContain(
        "drafted",
      );

      // Out of it, the draft stays one, marked ready as usual.
      expect((await move(loose.id, null)).metadata.status).toBe("draft");
      expect((await ready(loose.id)).metadata.status).toBe("todo");
    });

    it("refuses a quest started, completed, on hold, or of an epic that is not a draft", async ({
      expect,
    }) => {
      const it = await create("2.0.0", true);
      const working = await createTestEpic(alepha, project, {
        status: "ready",
      });
      const cases = [
        [{ acceptedAt: DAY, acceptedBy: user.id }, "the quest is started"],
        [{ acceptedAt: DAY, completedAt: DAY }, "the quest is completed"],
        [{ heldAt: DAY }, "the quest is on hold: lift the hold first"],
        [
          { epicId: working.id },
          `the quest belongs to Epic #E${working.number}, which is ready`,
        ],
      ] as const;
      for (const [row, why] of cases) {
        const one = await createTestQuest(alepha, project, row);
        await expect(move(one.id, it.id)).rejects.toThrow(
          `Cannot put quest #Q${one.shortId} in release 2.0.0: ${ONLY_DRAFTS}, and ${why}.`,
        );
        expect((await quest(one.id)).releaseId).toBeUndefined();
      }

      await expect(
        createQuest({ releaseId: it.id, epicId: working.id }),
      ).rejects.toThrow(ONLY_DRAFTS);
    });

    it("takes a draft epic with its quests, and refuses any other", async ({
      expect,
    }) => {
      const it = await create("2.0.0", true);
      const draft = await createTestEpic(alepha, project);
      const inside = await createTestQuest(alepha, project, {
        epicId: draft.id,
        draftAt: DAY,
      });
      await moveEpic(draft.id, it.id);
      expect((await quest(inside.id)).releaseId).toBe(it.id);
      expect((await quest(inside.id)).draftAt).toBeDefined();

      for (const status of [
        "ready",
        "in_progress",
        "completed",
        "shelved",
      ] as const) {
        const other = await createTestEpic(alepha, project, { status });
        await expect(moveEpic(other.id, it.id)).rejects.toThrow(
          `Cannot put Epic #E${other.number} in release 2.0.0: ${ONLY_DRAFTS}, and the epic is ${status.replace("_", " ")}.`,
        );
        expect((await epic(other.id)).releaseId).toBeUndefined();
      }
    });

    it("refuses a started quest leaving its own release for its epic's draft one", async ({
      expect,
    }) => {
      const later = await create("2.0.0", true);
      const now = await create("1.0.0");
      const holder = await createTestEpic(alepha, project, {
        releaseId: later.id,
      });
      const started = await createTestQuest(alepha, project, {
        epicId: holder.id,
        releaseId: now.id,
        acceptedAt: DAY,
        acceptedBy: user.id,
      });
      await expect(move(started.id, null)).rejects.toThrow(ONLY_DRAFTS);
      expect((await quest(started.id)).releaseId).toBe(now.id);
    });

    it("refuses a started quest attached to an epic of it, and drafts a to-do one", async ({
      expect,
    }) => {
      const it = await create("2.0.0", true);
      const holder = await createTestEpic(alepha, project, {
        releaseId: it.id,
      });
      const attach = (questId: number) =>
        epics.attachQuest(
          { params: { id: holder.id }, body: { questId } },
          { user },
        );
      const started = await createTestQuest(alepha, project, {
        acceptedAt: DAY,
        acceptedBy: user.id,
      });
      await expect(attach(started.id)).rejects.toThrow();
      expect((await quest(started.id)).epicId).toBeUndefined();

      const todo = await createTestQuest(alepha, project);
      await attach(todo.id);
      expect((await quest(todo.id)).draftAt).toBeDefined();
      expect((await quest(todo.id)).releaseId).toBe(it.id);
    });

    it("refuses a quest of it filed into a ready epic, which would make it to do", async ({
      expect,
    }) => {
      const it = await create("2.0.0", true);
      const mine = await createQuest({ releaseId: it.id });
      const working = await createTestEpic(alepha, project, {
        status: "ready",
      });
      await expect(
        epics.attachQuest(
          { params: { id: working.id }, body: { questId: mine.id } },
          { user },
        ),
      ).rejects.toThrow(ONLY_DRAFTS);
      expect((await quest(mine.id)).epicId).toBeUndefined();
    });
  });

  describe("what it holds back", () => {
    it("refuses to mark ready or accept a quest of it, naming the release", async ({
      expect,
    }) => {
      const it = await create("2.0.0", true);
      const one = await createQuest({ releaseId: it.id });
      await expect(ready(one.id)).rejects.toThrow(
        `Cannot mark quest #Q${one.shortId} ready: ${HELD_BACK}.`,
      );
      await expect(accept(one.id)).rejects.toThrow(
        `Cannot accept quest #Q${one.shortId}: ${HELD_BACK}.`,
      );

      await setDraft(it.id, false);
      await ready(one.id);
      expect((await accept(one.id)).metadata.status).toBe("in_progress");
    });

    it("refuses an epic of it, and its quests, naming the release", async ({
      expect,
    }) => {
      const it = await create("2.0.0", true);
      const holder = await createTestEpic(alepha, project, {
        releaseId: it.id,
      });
      const follower = await createTestQuest(alepha, project, {
        epicId: holder.id,
        draftAt: DAY,
      });
      await expect(readyEpic(holder.id)).rejects.toThrow(
        `Cannot mark Epic #E${holder.number} ready: ${HELD_BACK}.`,
      );
      await expect(accept(follower.id)).rejects.toThrow(HELD_BACK);
      await expect(ready(follower.id)).rejects.toThrow(HELD_BACK);
      expect((await epic(holder.id)).status).toBe("draft");

      await setDraft(it.id, false);
      await readyEpic(holder.id);
      expect((await quest(follower.id)).draftAt).toBeUndefined();
    });

    it("reads a quest's own release before its epic's", async ({ expect }) => {
      const later = await create("2.0.0", true);
      const now = await create("1.0.0");
      const holder = await createTestEpic(alepha, project, {
        releaseId: now.id,
      });
      const apart = await createTestQuest(alepha, project, {
        epicId: holder.id,
        releaseId: later.id,
        draftAt: DAY,
      });
      // Ready, the epic would make it to do inside a draft release.
      await expect(readyEpic(holder.id)).rejects.toThrow(
        `its quest #Q${apart.shortId} would become ready too, and ${HELD_BACK}`,
      );

      const other = await createTestEpic(alepha, project, {
        releaseId: later.id,
      });
      const early = await createTestQuest(alepha, project, {
        epicId: other.id,
        releaseId: now.id,
        draftAt: DAY,
      });
      // Its epic is the one that holds it back now, not the release.
      await expect(accept(early.id)).rejects.toThrow(`#E${other.number}`);
      await expect(accept(early.id)).rejects.not.toThrow(HELD_BACK);
    });

    it("keeps a quest a draft when it is unshelved or its hold lifts", async ({
      expect,
    }) => {
      const it = await create("2.0.0", true);
      const shelved = await createQuest({ releaseId: it.id });
      await quests.shelveQuest({ params: { id: shelved.id } }, { user });
      const back = await quests.unshelveQuest(
        { params: { id: shelved.id } },
        { user },
      );
      expect(back.metadata.status).toBe("draft");

      const holder = await createTestEpic(alepha, project, {
        releaseId: it.id,
      });
      const held = await createTestQuest(alepha, project, {
        epicId: holder.id,
        releaseId: it.id,
        draftAt: DAY,
        heldAt: DAY,
      });
      await epics.detachQuest(
        { params: { id: holder.id, questId: held.id } },
        { user },
      );
      const lifted = await quests.unholdQuest(
        { params: { id: held.id } },
        { user },
      );
      expect(lifted.metadata.status).toBe("draft");
    });

    it("keeps an epic of it a draft when it is unshelved", async ({
      expect,
    }) => {
      const it = await create("2.0.0", true);
      const holder = await createTestEpic(alepha, project, {
        releaseId: it.id,
      });
      const inside = await createTestQuest(alepha, project, {
        epicId: holder.id,
        draftAt: DAY,
      });
      await epics.shelveEpic({ params: { id: holder.id } }, { user });
      await epics.unshelveEpic({ params: { id: holder.id } }, { user });
      expect((await epic(holder.id)).status).toBe("draft");
      expect((await quest(inside.id)).draftAt).toBeDefined();
    });
  });

  describe("becoming the default", () => {
    it("opens with Set as default, and its quests and epics stay drafts", async ({
      expect,
    }) => {
      const it = await create("2.0.0", true);
      const holder = await createTestEpic(alepha, project, {
        releaseId: it.id,
      });
      const loose = await createQuest({ releaseId: it.id });

      const rows = await setDefault(it.id);

      expect(rows.find((row) => row.id === it.id)).toMatchObject({
        defaultSince: expect.any(String),
      });
      expect((await release(it.id)).draftAt).toBeUndefined();
      expect((await epic(holder.id)).status).toBe("draft");
      expect((await quest(loose.id)).draftAt).toBeDefined();
      expect(await actionsOn("2.0.0")).toContainEqual({
        action: "open",
        reason: "default",
      });
    });

    it("opens when publishing the default hands it on", async ({ expect }) => {
      const now = await create("1.0.0");
      const next = await create("1.1.0", true);
      const later = await create("2.0.0", true);
      const loose = await createQuest({ releaseId: next.id });
      await setDefault(now.id);

      await publish(now.id);

      const opened = await release(next.id);
      expect(opened.defaultSince).toBeDefined();
      expect(opened.draftAt).toBeUndefined();
      expect((await quest(loose.id)).draftAt).toBeDefined();
      // Only the one that takes it.
      expect((await release(later.id)).draftAt).toBeDefined();
      expect(await actionsOn("1.1.0")).toContainEqual({
        action: "open",
        reason: "default",
      });
    });

    it("stays a draft when the swap does not happen", async ({ expect }) => {
      const now = await create("1.0.0");
      const next = await create("2.0.0", true);
      await setDefault(now.id);
      const at = alepha.inject(DateTimeProvider).nowISOString();
      await repos.releases.updateById(next.id, { releasedAt: at });

      expect(
        await alepha.inject(DefaultReleaseService).set(project.id, next.id, at),
      ).toBe(false);
      expect((await release(next.id)).draftAt).toBeDefined();
      expect((await release(now.id)).defaultSince).toBeDefined();
    });
  });

  it("is left out of what reads as current, and marked in the reports", async ({
    expect,
  }) => {
    const later = await create("2.0.0", true);
    const report = () =>
      alepha
        .inject(ProjectReleasesReportService)
        .report(project.id, {} as never);
    expect((await report()).release).toBeUndefined();
    const now = await create("3.0.0");

    const both = await report();
    expect(both.release?.id).toBe(now.id);
    expect(both.releases.map((row) => [row.name, row.draft])).toEqual([
      ["3.0.0", undefined],
      ["2.0.0", true],
    ]);
    expect((await release(later.id)).draftAt).toBeDefined();
  });

  it("opens when a merge joins an open release to it", async ({ expect }) => {
    const target = await create("2.0.0", true);
    const kept = await create("3.0.0", true);
    const source = await createTestProject(alepha);
    const joined = await repos.releases.create({
      projectId: source.id,
      number: 1,
      tag: "2.0.0",
      title: "2.0.0",
    });
    await repos.releases.create({
      projectId: source.id,
      number: 2,
      tag: "3.0.0",
      title: "3.0.0",
      draftAt: DAY,
    });
    await createTestQuest(alepha, source, { releaseId: joined.id });

    await alepha.inject(ProjectMergeService).merge(source.id, project.id);

    expect((await release(target.id)).draftAt).toBeUndefined();
    expect((await release(kept.id)).draftAt).toBeDefined();
  });

  describe("over MCP", () => {
    const call = <R>(run: () => Promise<R> | R): Promise<R> =>
      alepha.context.run(async () => {
        alepha.store.set(currentUserAtom, user);
        return await run();
      });

    it("creates, lists, opens and puts back to draft, by tag", async ({
      expect,
    }) => {
      const tools = alepha.inject(ReleaseTools);
      const scope = { project: project.id };
      const made = await call(() =>
        tools.release_create.execute({ ...scope, tag: "2.0.0", draft: true }),
      );
      expect(made.draftAt).toBeDefined();
      const listed = await call(() => tools.release_list.execute(scope));
      expect(listed.releases[0]!.draftAt).toBeDefined();

      const opened = await call(() =>
        tools.release_update.execute({ ...scope, tag: "2.0.0", draft: false }),
      );
      expect(opened.draftAt).toBeUndefined();
      const back = await call(() =>
        tools.release_update.execute({ ...scope, tag: "2.0.0", draft: true }),
      );
      expect(back.draftAt).toBeDefined();
    });

    it("refuses to create and accept at once, writing nothing", async ({
      expect,
    }) => {
      await create("2.0.0", true);
      const tools = alepha.inject(QuestTools);
      const params = {
        project: project.id,
        title: "Later",
        description: "",
        area: "general",
        priority: "medium" as const,
        release_tag: "2.0.0",
      };
      await expect(
        call(() => tools.quest_create.execute({ ...params, accept: true })),
      ).rejects.toThrow(HELD_BACK);
      expect(
        await repos.quests.findMany({
          where: { projectId: { eq: project.id } },
        }),
      ).toEqual([]);

      const made = await call(() => tools.quest_create.execute(params));
      expect((await quest(made.id)).draftAt).toBeDefined();
    });

    it("refuses epic_set_status and quest_ready, naming the release", async ({
      expect,
    }) => {
      const it = await create("2.0.0", true);
      const holder = await createTestEpic(alepha, project, {
        releaseId: it.id,
      });
      const loose = await createQuest({ releaseId: it.id });
      await expect(
        call(() =>
          alepha.inject(EpicTools).epic_set_status.execute({
            project: project.id,
            number: holder.number,
            status: "ready",
          }),
        ),
      ).rejects.toThrow(HELD_BACK);
      await expect(
        call(() =>
          alepha.inject(QuestTools).quest_ready.execute({ id: loose.id }),
        ),
      ).rejects.toThrow(HELD_BACK);
    });

    /**
     * What a `quest_update` writes: the row, and an audit row.
     */
    const traceOf = async (id: number) => ({
      row: await quest(id),
      audits: (await audits.find({ type: "quest", size: 50 })).content.length,
    });
    const update = (params: Record<string, unknown> & { id: number }) =>
      call(() => alepha.inject(QuestTools).quest_update.execute(params));

    it("refuses a ready epic with a draft or published release, writing nothing (#Q6389)", async ({
      expect,
    }) => {
      const working = await createTestEpic(alepha, project, {
        status: "ready",
      });
      await create("2.0.0", true);
      await publish((await create("1.0.0")).id);
      const loose = await createQuest();
      const before = await traceOf(loose.id);

      for (const token of [{}, { expectedUpdatedAt: before.row.updatedAt }]) {
        const both = {
          id: loose.id,
          title: "Moved",
          epic_number: working.number,
          ...token,
        };
        await expect(update({ ...both, release_tag: "2.0.0" })).rejects.toThrow(
          ONLY_DRAFTS,
        );
        await expect(update({ ...both, release_tag: "1.0.0" })).rejects.toThrow(
          "it has been published",
        );
        expect(await traceOf(loose.id)).toEqual(before);
      }
    });

    it("moves a quest of a draft release to a ready epic and an open release in one call (#Q6389)", async ({
      expect,
    }) => {
      const later = await create("2.0.0", true);
      const open = await create("1.0.0");
      const other = await create("1.1.0");
      const working = await createTestEpic(alepha, project, {
        status: "ready",
        releaseId: other.id,
      });

      for (const withToken of [false, true]) {
        const mine = await createQuest({ releaseId: later.id });
        const answer = await update({
          id: mine.id,
          epic_number: working.number,
          release_tag: "1.0.0",
          ...(withToken
            ? { expectedUpdatedAt: (await quest(mine.id)).updatedAt }
            : {}),
        });
        const after = await quest(mine.id);
        expect(answer.status).toBe("todo");
        expect(answer.updatedAt).toBe(after.updatedAt);
        expect(after.epicId).toBe(working.id);
        // The release given, not the epic's.
        expect(after.releaseId).toBe(open.id);
        expect(after.draftAt).toBeUndefined();
      }

      // Out of the draft release, it ships with its epic.
      const follower = await createQuest({ releaseId: later.id });
      await update({
        id: follower.id,
        epic_number: working.number,
        release_tag: "",
      });
      expect((await quest(follower.id)).releaseId).toBe(other.id);
      expect((await quest(follower.id)).draftAt).toBeUndefined();
    });

    it("takes a quest out of a ready epic and into a draft release in one call (#Q6389)", async ({
      expect,
    }) => {
      const later = await create("2.0.0", true);
      const working = await createTestEpic(alepha, project, {
        status: "ready",
      });
      const mine = await createQuest({ epicId: working.id });

      const answer = await update({
        id: mine.id,
        epic_number: 0,
        release_tag: "2.0.0",
      });

      expect(answer.status).toBe("draft");
      expect((await quest(mine.id)).epicId).toBeUndefined();
      expect((await quest(mine.id)).releaseId).toBe(later.id);
    });

    it("writes no field when the epic refuses the quest (#Q6389)", async ({
      expect,
    }) => {
      const frozen = await createTestEpic(alepha, project, {
        status: "in_progress",
      });
      const loose = await createQuest();
      const before = await traceOf(loose.id);
      await expect(
        update({
          id: loose.id,
          title: "Moved",
          area: "elsewhere",
          epic_number: frozen.number,
          expectedUpdatedAt: before.row.updatedAt,
        }),
      ).rejects.toThrow("in progress");
      expect(await traceOf(loose.id)).toEqual(before);
    });
  });
});
