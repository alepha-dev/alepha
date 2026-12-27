import { ProjectController } from "@lore/core/api";
import { ProjectTools } from "@lore/core/mcp";
import { AreaService, EpicController } from "@lore/plan/api";
import { AreaTools, EpicTools, QuestTools } from "@lore/plan/mcp";
import { FolioTools } from "@lore/remember/mcp";
import { Alepha, AlephaError } from "alepha";
import { organizationMembers as members } from "alepha/api/organizations";
import { AlephaApiUsers, UserService } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { AlephaMcp } from "alepha/mcp";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity, currentUserAtom } from "alepha/security";
import { AlephaServer, NotFoundError } from "alepha/server";
import { AlephaFake } from "alepha/testing/faker";
import { describe, it } from "vitest";

import { bootLore } from "./fixtures/bootLore.ts";
import {
  createTestEpic,
  createTestFolio,
  filedEpicOf,
  createTestMemberByProjectId,
  createTestQuest,
  TestEntityRepositories,
} from "./fixtures/entities.ts";

/**
 * `members` is not part of `TestEntityRepositories` — this is the only spec
 * in this file that needs a non-owner project member. `ProjectController`
 * (already injected pre-`start()` below) has its own `members =
 * $repository(members)` field, which is what actually registers the table
 * in the FK closure; this class just gets a typed handle onto the same
 * table for direct inserts, the same shape as `insights-controller.spec.ts`
 * / `folio-permissions.spec.ts`'s `addMember` helpers.
 */
class MembersProbe {
  members = $repository(members);
}

/**
 * An `EpicController` whose attach always fails.
 *
 * The refusal the partial-write guards below need used to come free from
 * authorization: `attachQuest` / `attachFolio` were owner-only while
 * `quest_create` / `folio_create` needed membership, so a non-owner member
 * reached the attach and was refused. Epic mutations are member-gated now
 * (an epic groups quests and folios, both of which a member already
 * creates), so that path succeeds and can no longer produce the failure.
 *
 * What those guards are about is the COMPENSATION, not the gate: an attach
 * that fails for ANY reason must not leave a half-written row behind.
 * Injecting the failure is what keeps them alive independently of who is
 * allowed to attach — and substituting the service is how this codebase
 * mocks, `vi.mock` being banned.
 *
 * A quest's attach fails in the method `attachQuest` and `moveQuest` share.
 * `attachFolio`'s `$action` field is replaced by a plain async function.
 * Nothing here calls it over HTTP — the MCP tools invoke the method
 * directly — so losing its route registration costs this spec nothing.
 */
class FailingAttachEpicController extends EpicController {
  protected override async attach(): Promise<never> {
    throw new AlephaError("attach refused");
  }

  attachFolio = (async () => {
    throw new AlephaError("attach refused");
  }) as unknown as EpicController["attachFolio"];
}

/**
 * The epic surface over MCP.
 *
 * `quest_list` and a draft epic's quests have a history here. This file used
 * to pin that MCP `quest_list` listed them all, so an agent filing a quest
 * into a draft epic would see it on its next call; epic #31 reversed that (the
 * default matches the UI's quest list) and the cases below pin that
 * contract, read through the draft status since #E178: a draft epic's quests
 * are drafts, `status: "draft"` and `epic:` are the two ways to them, and a
 * fixture quest of a draft epic carries `draftAt` as the epic writes it.
 *
 * Pinned, like every other lore spec: the ROOT vitest config — the one CI
 * runs — sets `DATABASE_URL` to a Postgres URL, which this app's SQLite
 * provider rejects outright. A bare `Alepha.create()` passes under
 * `yarn w lore test` and fails under `yarn test`.
 */
const setup = async (options: { failEpicAttach?: boolean } = {}) => {
  const alepha = Alepha.create({
    env: { LOG_LEVEL: "error", SERVER_PORT: 0, DATABASE_URL: ":memory:" },
  });
  if (options.failEpicAttach) {
    alepha.with({
      provide: EpicController,
      use: FailingAttachEpicController,
    });
  }
  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with(AlephaFake);
  alepha.with(AlephaMcp);
  bootLore(alepha, ["api", "mcp"]);

  const repos = alepha.inject(TestEntityRepositories);
  alepha.inject(MembersProbe);
  const epicTools = alepha.inject(EpicTools);
  const questTools = alepha.inject(QuestTools);
  const folioTools = alepha.inject(FolioTools);
  const projectTools = alepha.inject(ProjectTools);
  const projectApi = alepha.inject(ProjectController);
  const users = alepha.inject(UserService);
  await alepha.start();

  // A real user row: membership carries a foreign key to it, so a made-up id
  // fails the constraint rather than the authorization check.
  const owner = await users.createUser({ username: "owner" });
  const OWNER = owner.id;

  /*
    Runs a tool the way the transport does.

    `execute()` is the entry point, and the caller's identity does NOT
    travel as an argument — the controllers behind these tools read it from
    the request context. So the call has to happen inside one, with the
    user seeded exactly where `$secure` looks.
  */
  const asUser = <R>(userId: string, fn: () => R): R =>
    alepha.context.run(() => {
      alepha.store.set(currentUserAtom, { id: userId, roles: ["user"] });
      return fn();
    });

  const call = (tool: any, params: Record<string, unknown>, userId = OWNER) =>
    asUser(userId, () => tool.execute(params));

  // Created through the controller, not by inserting a row: ownership lives
  // in a membership record, and `resolveProjectId` looks the project up
  // among the ones the caller belongs to. A bare row is a project nobody
  // owns.
  const project = await asUser(OWNER, () =>
    projectApi.createProject({ body: { title: "Test" } }),
  );

  /**
   * A member with no owner bit set — direct repo insert, bypassing the
   * invitation flow (same as `insights-controller.spec.ts` /
   * `folio-permissions.spec.ts`'s `addMember` helpers). `resolveProjectId`
   * needs `getMyProjects` to list this project for the member to reach any
   * tool at all, which is what the membership row buys.
   */
  const addNonOwnerMember = async (): Promise<string> => {
    const member = await users.createUser({
      username: `member-${crypto.randomUUID().slice(0, 8)}`,
    });
    await createTestMemberByProjectId(alepha, project.id, member.id);
    return member.id;
  };

  return {
    alepha,
    repos,
    epicTools,
    questTools,
    folioTools,
    projectTools,
    project,
    call,
    OWNER,
    addNonOwnerMember,
  };
};

describe("Lore MCP — epics", () => {
  /**
   * The whole agent-facing loop, driven by somebody who does not own the
   * project: forge an epic, file a quest under it, file a folio under it.
   * Epic mutations were owner-only until 2026-08-28, so every one of these
   * calls answered 403 for a member — including through the web UI, whose
   * "Create epic" entry has always been shown to every member.
   */
  it("a non-owner member can create an epic and file work under it", async ({
    expect,
  }) => {
    const {
      alepha,
      repos,
      project,
      epicTools,
      questTools,
      folioTools,
      call,
      addNonOwnerMember,
    } = await setup();
    const memberId = await addNonOwnerMember();

    const epic = await call(
      epicTools.epic_create,
      { project: project.id, title: "Member's epic" },
      memberId,
    );

    const quest = await call(
      questTools.quest_create,
      {
        project: project.id,
        title: "Member's quest",
        description: "",
        area: "Deploy",
        priority: "medium",
        epic_number: epic.number,
      },
      memberId,
    );

    const folio = await call(
      folioTools.folio_create,
      {
        project: project.id,
        title: "Member's folio",
        epic_number: epic.number,
      },
      memberId,
    );

    expect((await repos.quests.getById(quest.id)).epicId).toBe(epic.id);
    expect(await filedEpicOf(alepha, folio.id)).toBe(epic.id);
  });

  /**
   * ⚠️ This used to assert the opposite: that `quest_list` is never gated,
   * so an agent filing into a draft epic sees its quest on the next call.
   * That default made the tool disagree with the backlog a member looks at
   * (84 rows here against 5 in the UI on this project), with no parameter to
   * reconcile the two. Epic #31 flipped it: the default matches the UI, and
   * the two escape hatches below are what keep the original requirement.
   */
  it("quest_list hides a draft epic's quests by default, like the UI", async ({
    expect,
  }) => {
    const { alepha, project, questTools, call } = await setup();
    const epic = await createTestEpic(alepha, project, { status: "draft" });
    const parked = await createTestQuest(alepha, project, {
      epicId: epic.id,
      // As the epic writes it: a draft epic's quest is a draft.
      draftAt: "2026-01-01T00:00:00.000Z",
    });
    const loose = await createTestQuest(alepha, project);

    const result = await call(questTools.quest_list, { project: project.id });

    const listed = result.quests.map((q: any) => q.shortId);
    expect(listed).toContain(loose.shortId);
    expect(listed).not.toContain(parked.shortId);
  });

  it('quest_list lists them, as drafts, with status: "draft"', async ({
    expect,
  }) => {
    const { alepha, project, questTools, call } = await setup();
    const epic = await createTestEpic(alepha, project, { status: "draft" });
    const parked = await createTestQuest(alepha, project, {
      epicId: epic.id,
      // As the epic writes it: a draft epic's quest is a draft.
      draftAt: "2026-01-01T00:00:00.000Z",
    });

    const result = await call(questTools.quest_list, {
      project: project.id,
      status: "draft",
    });

    expect(
      result.quests.map((q: any) => [q.shortId, q.status, q.epic?.status]),
    ).toEqual([[parked.shortId, "draft", "draft"]]);
  });

  it("quest_list filtered on an epic returns its drafts, with no flag", async ({
    expect,
  }) => {
    // The case the old default existed for: an agent that just filed a quest
    // into a draft epic reads it back by addressing the epic.
    const { alepha, project, questTools, call } = await setup();
    const epic = await createTestEpic(alepha, project, { status: "draft" });
    const parked = await createTestQuest(alepha, project, {
      epicId: epic.id,
      // As the epic writes it: a draft epic's quest is a draft.
      draftAt: "2026-01-01T00:00:00.000Z",
    });

    const result = await call(questTools.quest_list, {
      project: project.id,
      epic: epic.id,
    });

    expect(result.quests.map((q: any) => q.shortId)).toContain(parked.shortId);
  });

  it("quest_create with accept: true into a draft epic creates the quest and reports the refusal", async ({
    expect,
  }) => {
    // The common `acceptNote` case since epic #31: the quest is filed, the
    // accept is refused by the epic phase gate, and the note is the server's
    // own message. It says the epic is not ready and stops there: whether a
    // spec is done is the owner's call, not the agent's (#Q2223).
    const { alepha, repos, project, questTools, call } = await setup();
    const epic = await createTestEpic(alepha, project, { status: "draft" });

    const created = await call(questTools.quest_create, {
      project: project.id,
      title: "Parked on arrival",
      description: "",
      area: "Deploy",
      priority: "medium",
      epic_number: epic.number,
      accept: true,
    });

    expect(created.acceptedAt).toBeUndefined();
    expect(created.acceptNote).toBe(
      `Cannot accept quest #Q${created.shortId}: Epic #E${epic.number} is a draft, and not ready for development yet.`,
    );
    const row = await repos.quests.getById(created.id);
    expect(row.epicId).toBe(epic.id);
    expect(row.acceptedAt).toBeUndefined();
  });

  it("resolves epic_number to the global epic id, scoped to the project", async ({
    expect,
  }) => {
    const { alepha, repos, project, questTools, call } = await setup();
    const epic = await createTestEpic(alepha, project, { status: "draft" });

    const created = await call(questTools.quest_create, {
      project: project.id,
      title: "Artifact registry",
      description: "",
      area: "Deploy",
      priority: "medium",
      epic_number: epic.number,
    });

    expect((await repos.quests.getById(created.id)).epicId).toBe(epic.id);
  });

  describe("epic_list", () => {
    it("lists epics with status, questCount and the progress rollup", async ({
      expect,
    }) => {
      const { alepha, project, epicTools, call } = await setup();
      const epic = await createTestEpic(alepha, project, {
        title: "Lore Deploy",
        status: "draft",
      });
      await createTestQuest(alepha, project, { epicId: epic.id });

      const result = await call(epicTools.epic_list, { project: project.id });

      expect(result.epics).toHaveLength(1);
      expect(result.epics[0]).toMatchObject({
        number: epic.number,
        title: "Lore Deploy",
        status: "draft",
        questCount: 1,
        progress: { completed: 0, total: 1 },
      });
    });
  });

  describe("epic_get", () => {
    it("fetches a single epic by its per-project number", async ({
      expect,
    }) => {
      const { alepha, project, epicTools, call } = await setup();
      const epic = await createTestEpic(alepha, project, { title: "Deploy" });

      const result = await call(epicTools.epic_get, {
        project: project.id,
        number: epic.number,
      });

      expect(result.id).toBe(epic.id);
      expect(result.title).toBe("Deploy");
      expect(result.projectId).toBe(project.id);
    });

    it("throws NotFoundError for a number that does not exist in the project", async ({
      expect,
    }) => {
      const { project, epicTools, call } = await setup();

      await expect(
        call(epicTools.epic_get, { project: project.id, number: 999 }),
      ).rejects.toThrow();
    });
  });

  describe("epic_create", () => {
    it("creates an epic in 'draft'", async ({ expect }) => {
      const { project, epicTools, call } = await setup();

      const created = await call(epicTools.epic_create, {
        project: project.id,
        title: "Lore Deploy",
      });

      expect(created.status).toBe("draft");
      expect(created.title).toBe("Lore Deploy");
      expect(created.number).toBe(1);
    });
  });

  describe("epic_update", () => {
    it("updates title and description", async ({ expect }) => {
      const { alepha, project, epicTools, call } = await setup();
      const epic = await createTestEpic(alepha, project, { title: "Old" });

      const updated = await call(epicTools.epic_update, {
        project: project.id,
        number: epic.number,
        title: "New title",
      });

      expect(updated.title).toBe("New title");
    });
  });

  describe("epic_set_status", () => {
    it("marks an epic ready without touching its quests", async ({
      expect,
    }) => {
      const { alepha, repos, project, epicTools, call } = await setup();
      const epic = await createTestEpic(alepha, project, {
        status: "draft",
      });
      const quest = await createTestQuest(alepha, project, {
        epicId: epic.id,
      });
      const questUpdatedAtBefore = (await repos.quests.getById(quest.id))
        .updatedAt;

      const ready = await call(epicTools.epic_set_status, {
        project: project.id,
        number: epic.number,
        status: "ready",
      });

      expect(ready.status).toBe("ready");
      expect((await repos.quests.getById(quest.id)).updatedAt).toEqual(
        questUpdatedAtBefore,
      );
    });

    it("offers only the two hand-set statuses in its schema", async ({
      expect,
    }) => {
      // An agent reads the tool schema on connect. `in_progress` and
      // `completed` are written by the quest requests, so they must not be
      // offered as something to ask for.
      const { epicTools } = await setup();

      expect(
        epicTools.epic_set_status.options.schema?.params.shape.status.options,
      ).toEqual(["draft", "ready"]);
    });
  });

  describe("epic_shelve and epic_unshelve", () => {
    it("shelves the open quests, reports the count, and brings them back", async ({
      expect,
    }) => {
      const { alepha, repos, project, epicTools, call } = await setup();
      const epic = await createTestEpic(alepha, project, { status: "ready" });
      const quest = await createTestQuest(alepha, project, { epicId: epic.id });

      const shelved = await call(epicTools.epic_shelve, {
        project: project.id,
        number: epic.number,
      });
      expect(shelved).toMatchObject({
        number: epic.number,
        status: "shelved",
        movedQuests: 1,
      });
      expect((await repos.quests.getById(quest.id)).shelvedAt).toBeDefined();

      const back = await call(epicTools.epic_unshelve, {
        project: project.id,
        number: epic.number,
      });
      expect(back).toMatchObject({ status: "draft", movedQuests: 1 });
      expect((await repos.quests.getById(quest.id)).shelvedAt).toBeUndefined();
    });

    it("say what moves in their first sentence, and the status lists name shelved", async ({
      expect,
    }) => {
      // Agents decide from the tool list alone (#Q2671).
      const { epicTools } = await setup();
      const first = (description: string) => description.split(". ")[0];
      expect(first(epicTools.epic_shelve.description)).toMatch(
        /every open quest in it/,
      );
      expect(first(epicTools.epic_unshelve.description)).toMatch(
        /ONLY the quests epic_shelve set aside/,
      );
      expect(epicTools.epic_list.description).toMatch(/completed and shelved/);
      expect(epicTools.epic_set_status.description).toMatch(/epic_shelve/);
    });

    it("refuses a completed epic with a message naming it", async ({
      expect,
    }) => {
      const { alepha, project, epicTools, call } = await setup();
      const epic = await createTestEpic(alepha, project, {
        status: "completed",
      });

      await expect(
        call(epicTools.epic_shelve, {
          project: project.id,
          number: epic.number,
        }),
      ).rejects.toThrow(
        `Cannot shelve Epic #E${epic.number}: it is completed.`,
      );
    });
  });

  describe("epic_delete", () => {
    it("deletes the epic's quests and keeps its folios, unfiled", async ({
      expect,
    }) => {
      // Deleting an epic deletes its quests (#Q2666), and the tool's
      // description has to say so: an agent reading only the tool list must
      // not have to guess whether it is about to erase the work filed under
      // the epic. Folios are knowledge and survive the plan.
      const { alepha, repos, project, epicTools, call } = await setup();
      const epic = await createTestEpic(alepha, project);
      const quest = await createTestQuest(alepha, project, { epicId: epic.id });
      const folio = await createTestFolio(alepha, project, { epicId: epic.id });

      const result = await call(epicTools.epic_delete, {
        project: project.id,
        number: epic.number,
      });

      expect(result).toEqual({ ok: true, deletedQuests: 1 });
      expect(
        await repos.quests.findOne({ where: { id: { eq: quest.id } } }),
      ).toBeUndefined();
      expect(await repos.folios.getById(folio.id)).toBeDefined();
      expect(await filedEpicOf(alepha, folio.id)).toBeUndefined();
    });

    it("refuses an in-progress epic, names it, and points at epic_shelve", async ({
      expect,
    }) => {
      const { alepha, repos, project, epicTools, call } = await setup();
      const epic = await createTestEpic(alepha, project, {
        status: "in_progress",
      });
      const quest = await createTestQuest(alepha, project, { epicId: epic.id });

      await expect(
        call(epicTools.epic_delete, {
          project: project.id,
          number: epic.number,
        }),
      ).rejects.toThrow(
        `Cannot delete Epic #E${epic.number}: it is in progress, and deleting it would delete started work. Shelve the epic instead.`,
      );
      expect((await repos.quests.getById(quest.id)).epicId).toBe(epic.id);
    });

    it("says in its first sentence that the quests are deleted", async ({
      expect,
    }) => {
      // Agents decide from the tool list alone, and this description used to
      // promise the opposite.
      const { epicTools } = await setup();
      const firstSentence = epicTools.epic_delete.description.split(". ")[0];
      expect(firstSentence).toMatch(/AND every quest filed under it/);
    });

    it("removes the epic from epic_list, epic_get and project_context", async ({
      expect,
    }) => {
      // `epics` carries `deletedAt`, so a plain soft delete would leave the
      // row readable on all three surfaces while the caller believed it gone.
      // `deleteEpic` passes `force: true` for exactly that reason.
      const { alepha, project, epicTools, projectTools, call } = await setup();
      const doomed = await createTestEpic(alepha, project, { title: "Doomed" });
      const kept = await createTestEpic(alepha, project, { title: "Kept" });

      await call(epicTools.epic_delete, {
        project: project.id,
        number: doomed.number,
      });

      const list = await call(epicTools.epic_list, { project: project.id });
      expect(list.epics.map((e: any) => e.number)).toEqual([kept.number]);

      await expect(
        call(epicTools.epic_get, {
          project: project.id,
          number: doomed.number,
        }),
      ).rejects.toThrow();

      const context = await call(projectTools.project_context, {
        project: project.id,
      });
      expect(context.epics.map((e: any) => e.title)).toEqual(["Kept"]);
    });

    it("refuses a caller who does not belong to the project", async ({
      expect,
    }) => {
      // Not a new behaviour: `resolveProjectId` filters through
      // `getMyProjects`, and `deleteEpic` carries its own `$ownsProject`.
      // Pinned anyway because this is the most destructive surface
      // `EpicTools` exposes, and both of those gates sit outside the tool.
      const { alepha, repos, project, epicTools, call } = await setup();
      const epic = await createTestEpic(alepha, project);
      const stranger = crypto.randomUUID();

      // `NotFoundError` and not `ForbiddenError`, asserted rather than left
      // to a bare `toThrow()`: the refusal has to come from the
      // membership filter, and a bare assertion would also pass if the call
      // died on a broken fixture. The project is reported as not found
      // rather than forbidden, so the tool leaks no existence either.
      await expect(
        call(
          epicTools.epic_delete,
          { project: project.id, number: epic.number },
          stranger,
        ),
      ).rejects.toThrow(NotFoundError);

      expect(await repos.epics.getById(epic.id)).toBeDefined();
    });
  });

  describe("project_context — epic index", () => {
    it("lists every epic with number, title, status, questCount and completed", async ({
      expect,
    }) => {
      // Without this index a project with a draft epic's worth of quests
      // shows up as unrelated noise — no signal they're one parked subject.
      // `completed` is what tells "draft, 2 specified" from "draft, 2
      // shipped" at orientation (epic #27 was the second and nobody saw).
      const { alepha, project, projectTools, call } = await setup();
      const epic = await createTestEpic(alepha, project, {
        title: "Lore Deploy",
        status: "draft",
      });
      await createTestQuest(alepha, project, { epicId: epic.id });
      await createTestQuest(alepha, project, {
        epicId: epic.id,
        completedAt: "2026-09-04T00:00:00.000Z",
      });

      const result = await call(projectTools.project_context, {
        project: project.id,
      });

      expect(result.epics).toEqual([
        {
          number: epic.number,
          title: "Lore Deploy",
          status: "draft",
          questCount: 2,
          completed: 1,
        },
      ]);
    });

    it("returns an empty array for a project with no epics", async ({
      expect,
    }) => {
      const { project, projectTools, call } = await setup();

      const result = await call(projectTools.project_context, {
        project: project.id,
      });

      expect(result.epics).toEqual([]);
    });
  });

  describe("quest_update — epic_number", () => {
    it("reparents a quest to a different epic", async ({ expect }) => {
      const { alepha, repos, project, questTools, call } = await setup();
      const epic = await createTestEpic(alepha, project);
      const quest = await createTestQuest(alepha, project);

      await call(questTools.quest_update, {
        id: quest.id,
        epic_number: epic.number,
      });

      expect((await repos.quests.getById(quest.id)).epicId).toBe(epic.id);
    });

    it("passing 0 clears the quest's epic link", async ({ expect }) => {
      const { alepha, repos, project, questTools, call } = await setup();
      const epic = await createTestEpic(alepha, project);
      const quest = await createTestQuest(alepha, project, {
        epicId: epic.id,
      });

      await call(questTools.quest_update, {
        id: quest.id,
        epic_number: 0,
      });

      expect((await repos.quests.getById(quest.id)).epicId).toBeUndefined();
    });
  });

  describe("epic_number failure does not leave a partial write", () => {
    /*
      `quest_create` / `quest_update` set `epicId` through a SECOND call to
      `EpicController`, because the quest actions have no such field. That
      second call can fail on its own, and these guard against the failure
      leaving a half-done side effect behind: a created-but-unattached quest
      an agent would duplicate on every retry, or a title written when the
      epic move it was paired with did not happen.

      The failure is injected (`failEpicAttach`) rather than borrowed from
      authorization — see `FailingAttachEpicController`. It used to come
      from the owner gate on `attachQuest`, which is membership now.
    */

    it("quest_create: a refused attach leaves no quest row behind", async ({
      expect,
    }) => {
      const { alepha, repos, project, questTools, call } = await setup({
        failEpicAttach: true,
      });
      const epic = await createTestEpic(alepha, project);
      const before = await repos.quests.count({
        projectId: { eq: project.id },
      });

      await expect(
        call(questTools.quest_create, {
          project: project.id,
          title: "Should not survive",
          description: "",
          area: "Deploy",
          priority: "medium",
          epic_number: epic.number,
        }),
      ).rejects.toThrow();

      const after = await repos.quests.count({
        projectId: { eq: project.id },
      });
      expect(after).toBe(before);
    });

    it("quest_update: a refused attach leaves the other fields unchanged", async ({
      expect,
    }) => {
      const { alepha, repos, project, questTools, call } = await setup({
        failEpicAttach: true,
      });
      const epic = await createTestEpic(alepha, project);

      // No `epic_number` on the create — that call must succeed, so the
      // only thing the update below can be refused for is the epic move.
      // Without it the title would be unchanged for an unrelated reason
      // and the test would not distinguish the two.
      const created = await call(questTools.quest_create, {
        project: project.id,
        title: "Original title",
        description: "",
        area: "Deploy",
        priority: "medium",
      });

      await expect(
        call(questTools.quest_update, {
          id: created.id,
          title: "Changed title",
          epic_number: epic.number,
        }),
      ).rejects.toThrow();

      expect((await repos.quests.getById(created.id)).title).toBe(
        "Original title",
      );
    });
  });

  describe("folio_create — epic_number", () => {
    it("attaches the new folio to the epic and returns the epic ref", async ({
      expect,
    }) => {
      // Before this, an agent had no way to file a folio under an epic: the
      // web picker could, `folio_create` could not, so every design folio an
      // agent wrote landed unattached and the epic's Folios tab read 0.
      const { alepha, project, folioTools, call } = await setup();
      const epic = await createTestEpic(alepha, project, {
        title: "Lore Deploy",
        status: "draft",
      });

      const created = await call(folioTools.folio_create, {
        project: project.id,
        title: "Deploy design",
        content: "# Design",
        epic_number: epic.number,
      });

      expect(await filedEpicOf(alepha, created.id)).toBe(epic.id);
      expect(created.epic).toEqual({
        number: epic.number,
        title: "Lore Deploy",
        status: "draft",
      });
    });

    it("without a directory, files the folio beside the epic's oldest folio held in one", async ({
      expect,
    }) => {
      // The "Work on it" prompt files its outcome folio with `epic_number`
      // alone, and it used to land at the root, away from the spec (#Q2474).
      const { alepha, repos, project, folioTools, call } = await setup();
      const epic = await createTestEpic(alepha, project);
      const specs = await call(folioTools.directory_create, {
        project: project.id,
        name: "specs",
      });
      const later = await call(folioTools.directory_create, {
        project: project.id,
        name: "later",
      });
      // A root folio of the epic is skipped, and the older of the two held in
      // a directory decides, whatever order the rows were written in.
      await createTestFolio(alepha, project, {
        epicId: epic.id,
        createdAt: "2026-01-01T00:00:00.000Z",
      });
      await createTestFolio(alepha, project, {
        epicId: epic.id,
        directoryId: later.id,
        createdAt: "2026-03-01T00:00:00.000Z",
      });
      await createTestFolio(alepha, project, {
        epicId: epic.id,
        directoryId: specs.id,
        createdAt: "2026-02-01T00:00:00.000Z",
      });

      const created = await call(folioTools.folio_create, {
        project: project.id,
        title: "Outcome",
        epic_number: epic.number,
      });

      expect((await repos.folios.getById(created.id)).directoryId).toBe(
        specs.id,
      );
    });

    it("an explicit directory wins over the epic's", async ({ expect }) => {
      const { alepha, repos, project, folioTools, call } = await setup();
      const epic = await createTestEpic(alepha, project);
      const specs = await call(folioTools.directory_create, {
        project: project.id,
        name: "specs",
      });
      const elsewhere = await call(folioTools.directory_create, {
        project: project.id,
        name: "elsewhere",
      });
      await createTestFolio(alepha, project, {
        epicId: epic.id,
        directoryId: specs.id,
      });

      const created = await call(folioTools.folio_create, {
        project: project.id,
        title: "Outcome",
        epic_number: epic.number,
        directory_shortId: elsewhere.shortId,
      });

      expect((await repos.folios.getById(created.id)).directoryId).toBe(
        elsewhere.id,
      );
    });

    it("stays at the root when no folio of the epic sits in a directory", async ({
      expect,
    }) => {
      const { alepha, repos, project, folioTools, call } = await setup();
      const epic = await createTestEpic(alepha, project);
      const other = await createTestEpic(alepha, project);
      const specs = await call(folioTools.directory_create, {
        project: project.id,
        name: "specs",
      });
      // Another epic's directory is not this one's.
      await createTestFolio(alepha, project, {
        epicId: other.id,
        directoryId: specs.id,
      });
      await createTestFolio(alepha, project, { epicId: epic.id });

      const created = await call(folioTools.folio_create, {
        project: project.id,
        title: "Outcome",
        epic_number: epic.number,
      });

      expect(
        (await repos.folios.getById(created.id)).directoryId,
      ).toBeUndefined();
    });

    it("a refused attach leaves no folio row behind", async ({ expect }) => {
      // Same cleanup contract as quest_create: no orphaned, unlinked folio
      // for an agent to duplicate on retry. Failure injected, see
      // `FailingAttachEpicController`.
      const { alepha, repos, project, folioTools, call } = await setup({
        failEpicAttach: true,
      });
      const epic = await createTestEpic(alepha, project);
      const before = await repos.folios.count({
        projectId: { eq: project.id },
      });

      await expect(
        call(folioTools.folio_create, {
          project: project.id,
          title: "Should not survive",
          epic_number: epic.number,
        }),
      ).rejects.toThrow();

      const after = await repos.folios.count({
        projectId: { eq: project.id },
      });
      expect(after).toBe(before);
    });
  });

  describe("folio_update — epic_number", () => {
    it("reparents a folio to a different epic", async ({ expect }) => {
      const { alepha, project, folioTools, call } = await setup();
      const epic = await createTestEpic(alepha, project);
      const folio = await createTestFolio(alepha, project);

      const updated = await call(folioTools.folio_update, {
        id: folio.id,
        epic_number: epic.number,
      });

      expect(await filedEpicOf(alepha, folio.id)).toBe(epic.id);
      expect(updated.epic?.number).toBe(epic.number);
    });

    it("passing 0 clears the folio's epic link", async ({ expect }) => {
      const { alepha, project, folioTools, call } = await setup();
      const epic = await createTestEpic(alepha, project);
      const folio = await createTestFolio(alepha, project, {
        epicId: epic.id,
      });

      const updated = await call(folioTools.folio_update, {
        id: folio.id,
        epic_number: 0,
      });

      expect(await filedEpicOf(alepha, folio.id)).toBeUndefined();
      expect(updated.epic).toBeUndefined();
    });

    it("a refused attach leaves the other fields unchanged", async ({
      expect,
    }) => {
      // The epic move runs BEFORE the field update, so a failed attach
      // throws before `title` is written.
      const { alepha, repos, project, folioTools, call } = await setup({
        failEpicAttach: true,
      });
      const epic = await createTestEpic(alepha, project);
      const created = await call(folioTools.folio_create, {
        project: project.id,
        title: "Original title",
      });

      await expect(
        call(folioTools.folio_update, {
          id: created.id,
          title: "Changed title",
          epic_number: epic.number,
        }),
      ).rejects.toThrow();

      expect((await repos.folios.getById(created.id)).title).toBe(
        "Original title",
      );
    });
  });

  describe("folio reads carry the epic", () => {
    it("folio_get returns the epic ref, and nothing for an unattached folio", async ({
      expect,
    }) => {
      const { alepha, project, folioTools, call } = await setup();
      const epic = await createTestEpic(alepha, project, { title: "Deploy" });
      const attached = await createTestFolio(alepha, project, {
        epicId: epic.id,
      });
      const loose = await createTestFolio(alepha, project);

      const a = await call(folioTools.folio_get, { id: attached.id });
      const b = await call(folioTools.folio_get, { id: loose.id });

      expect(a.epic).toEqual({
        number: epic.number,
        title: "Deploy",
        status: "draft",
      });
      expect(b.epic).toBeUndefined();
    });

    it("folio_list carries the epic ref and narrows on the `epic` filter", async ({
      expect,
    }) => {
      const { alepha, project, folioTools, call } = await setup();
      const epic = await createTestEpic(alepha, project);
      const other = await createTestEpic(alepha, project);
      const inEpic = await createTestFolio(alepha, project, {
        epicId: epic.id,
      });
      await createTestFolio(alepha, project, { epicId: other.id });
      await createTestFolio(alepha, project);

      const all = await call(folioTools.folio_list, { project: project.id });
      const filtered = await call(folioTools.folio_list, {
        project: project.id,
        epic: epic.id,
      });

      expect(all.folios).toHaveLength(3);
      expect(
        all.folios.find((f: any) => f.shortId === inEpic.shortId).epic.number,
      ).toBe(epic.number);
      expect(filtered.folios.map((f: any) => f.shortId)).toEqual([
        inEpic.shortId,
      ]);
    });

    it("epic_get lists the attached folios", async ({ expect }) => {
      // An epic "owns quests and folios"; quests were reachable through
      // quest_list's `epic` filter, folios through nothing at all.
      const { alepha, project, epicTools, call } = await setup();
      const epic = await createTestEpic(alepha, project);
      const folio = await createTestFolio(alepha, project, {
        epicId: epic.id,
        title: "Design",
        summary: "The design record",
      });
      await createTestFolio(alepha, project);

      const result = await call(epicTools.epic_get, {
        project: project.id,
        number: epic.number,
      });

      expect(result.folios).toEqual([
        {
          shortId: folio.shortId,
          title: "Design",
          summary: "The design record",
          updatedAt: folio.updatedAt,
        },
      ]);
    });

    it("project_context's folio index says which epic a folio belongs to", async ({
      expect,
    }) => {
      const { alepha, project, projectTools, call } = await setup();
      const epic = await createTestEpic(alepha, project);
      const attached = await createTestFolio(alepha, project, {
        epicId: epic.id,
      });
      const loose = await createTestFolio(alepha, project);

      const result = await call(projectTools.project_context, {
        project: project.id,
      });

      const byShortId = new Map(
        result.folios.items.map((f: any) => [f.shortId, f]),
      );
      expect((byShortId.get(attached.shortId) as any).epicNumber).toBe(
        epic.number,
      );
      expect((byShortId.get(loose.shortId) as any).epicNumber).toBeUndefined();
    });
  });
});

describe("Lore MCP - quest_list paging", () => {
  it("honours a raw offset instead of flooring it to a page", async ({
    expect,
  }) => {
    const { alepha, project, questTools, call } = await setup();

    // Titles carry their creation order, and the default sort is
    // `-updatedAt`, so the newest is first.
    for (let i = 0; i < 10; i++) {
      await createTestQuest(alepha, project, { title: `Q${i}` });
    }

    const all = await call(questTools.quest_list, {
      project: project.id,
      limit: 10,
    });
    expect(all.quests).toHaveLength(10);

    // `offset: 3, limit: 4` used to become `page: 0` (3 / 4 floored), so it
    // returned rows 0-3 while the tool doc promised 3-6.
    const window = await call(questTools.quest_list, {
      project: project.id,
      limit: 4,
      offset: 3,
    });

    expect(window.quests.map((q: any) => q.shortId)).toEqual(
      all.quests.slice(3, 7).map((q: any) => q.shortId),
    );
  });

  it("keeps a page-aligned offset working", async ({ expect }) => {
    const { alepha, project, questTools, call } = await setup();
    for (let i = 0; i < 6; i++) {
      await createTestQuest(alepha, project, { title: `Q${i}` });
    }

    const all = await call(questTools.quest_list, {
      project: project.id,
      limit: 6,
    });
    const second = await call(questTools.quest_list, {
      project: project.id,
      limit: 2,
      offset: 2,
    });

    expect(second.quests.map((q: any) => q.shortId)).toEqual(
      all.quests.slice(2, 4).map((q: any) => q.shortId),
    );
  });

  /**
   * `area_delete` (#Q3958): by name and project, refused on an area that
   * still holds quests, with the count.
   */
  describe("area_delete", () => {
    it("deletes an empty area by its exact name", async ({ expect }) => {
      const { alepha, project, call } = await setup();
      const areas = alepha.inject(AreaService);
      await areas.ensureArea(project.id, "lore/code");

      await expect(
        call(alepha.inject(AreaTools).area_delete, {
          project: project.id,
          name: "Lore/Code",
        }),
      ).rejects.toThrow('Area "Lore/Code" not found in this project.');

      const result = await call(alepha.inject(AreaTools).area_delete, {
        project: project.id,
        name: "lore/code",
      });

      expect(result).toEqual({ ok: true });
      expect(
        (await areas.listWithStats(project.id)).map((it) => it.name),
      ).not.toContain("lore/code");
    });

    it("refuses an area that holds quests, naming how many", async ({
      expect,
    }) => {
      const { alepha, project, call } = await setup();
      await alepha.inject(AreaService).ensureArea(project.id, "lore/code");
      await createTestQuest(alepha, project, { area: "lore/code" });
      await createTestQuest(alepha, project, { area: "lore/code" });

      await expect(
        call(alepha.inject(AreaTools).area_delete, {
          project: project.id,
          name: "lore/code",
        }),
      ).rejects.toThrow(
        'Area "lore/code" still holds 2 quests. Merge it into another area instead.',
      );
    });
  });
});
