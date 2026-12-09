import { ProjectController } from "@lore/core/api";
import { Alepha, z } from "alepha";
import { AdminUserController, AlephaApiUsers } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaEmail } from "alepha/email";
import { AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { AlephaFake, FakeProvider } from "alepha/testing/faker";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { QuestController } from "../src/api/index.ts";
import { LorePlanApi } from "../src/api/index.ts";
import {
  createTestMemberByProjectId,
  WorkTestEntities,
} from "../src/testing/index.ts";

/**
 * `assignQuest` (quest #1213) is the other half of `acceptQuest`: work
 * moving BETWEEN people rather than being picked up. It is the first quest
 * mutation whose subject is somebody other than the caller, so the gate on
 * the target — not just on the caller — is what these specs are mostly for.
 */

const adminUser = { id: crypto.randomUUID(), roles: ["admin"] };

const userDataSchema = z.object({
  username: z.string(),
  email: z.email(),
});

interface TestContext {
  alepha: Alepha;
  admin: AdminUserController;
  projects: ProjectController;
  quests: QuestController;
  fake: FakeProvider;
  repos: WorkTestEntities;
  dt: DateTimeProvider;
}

const setup = async (): Promise<TestContext> => {
  const alepha = Alepha.create({
    env: { LOG_LEVEL: "error", SERVER_PORT: 0, DATABASE_URL: ":memory:" },
  });
  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with(AlephaFake);
  alepha.with(LorePlanApi);

  const repos = alepha.inject(WorkTestEntities);
  await alepha.start();

  return {
    alepha,
    admin: alepha.inject(AdminUserController),
    projects: alepha.inject(ProjectController),
    quests: alepha.inject(QuestController),
    fake: alepha.inject(FakeProvider),
    repos,
    dt: alepha.inject(DateTimeProvider),
  };
};

describe("assignQuest", () => {
  let ctx: TestContext;

  beforeEach(async () => {
    ctx = await setup();
  });

  afterEach(async () => {
    await ctx.alepha.stop();
  });

  const makeUser = async () => {
    const created = await ctx.admin.createUser.fetch(
      { body: { ...ctx.fake.generate(userDataSchema), roles: ["user"] } },
      { user: adminUser },
    );
    return { id: created.data.id, roles: created.data.roles };
  };

  const setupProject = async () => {
    const owner = await makeUser();
    const project = await ctx.projects.createProject.fetch(
      { body: { title: "Assign probe" } },
      { user: owner },
    );
    const projectId = project.data.id;

    const quest = await ctx.quests.createQuest.fetch(
      {
        body: {
          title: "Hand me over",
          description: "<p>x</p>",
          area: "core",
          priority: "medium",
          projectId,
          objectives: [],
        },
      },
      { user: owner },
    );

    return { owner, projectId, quest: quest.data };
  };

  /**
   * A member joins by row; the owner is a member by virtue of creating the
   * project, which `isMemberById` honours the same way `isMember` does.
   */
  const addMember = async (projectId: number) => {
    const user = await makeUser();
    await createTestMemberByProjectId(ctx.alepha, projectId, user.id);
    return user;
  };

  describe("handing work over", () => {
    it("assigns the quest to another member, and it stays todo (#E196)", async () => {
      const { owner, projectId, quest } = await setupProject();
      const other = await addMember(projectId);

      const res = await ctx.quests.assignQuest.fetch(
        { params: { id: quest.id }, body: { userId: other.id } },
        { user: owner },
      );

      expect(res.data.acceptedBy).toBe(other.id);
      expect(res.data.acceptedAt).toBeFalsy();
      expect(res.data.kanbanColumn).toBeFalsy();
      expect(res.data.metadata.status).toBe("todo");
    });

    it("records who received it, so the history is not just 'assigned'", async () => {
      const { owner, projectId, quest } = await setupProject();
      const other = await addMember(projectId);

      await ctx.quests.assignQuest.fetch(
        { params: { id: quest.id }, body: { userId: other.id } },
        { user: owner },
      );

      const stored = await ctx.repos.quests.getOne({
        where: { id: { eq: quest.id } },
      });
      const entry = stored.history.at(-1);
      expect(entry?.action).toBe("assigned");
      expect(entry?.by).toBe(owner.id);
      expect(entry?.targetUserId).toBe(other.id);
    });

    it("is a no-op when the quest is already theirs", async () => {
      const { owner, projectId, quest } = await setupProject();
      const other = await addMember(projectId);

      await ctx.quests.assignQuest.fetch(
        { params: { id: quest.id }, body: { userId: other.id } },
        { user: owner },
      );
      await ctx.quests.assignQuest.fetch(
        { params: { id: quest.id }, body: { userId: other.id } },
        { user: owner },
      );

      const stored = await ctx.repos.quests.getOne({
        where: { id: { eq: quest.id } },
      });
      const assignedRows = stored.history.filter(
        (h) => h.action === "assigned",
      );
      expect(assignedRows).toHaveLength(1);
    });
  });

  /**
   * The gate that makes this different from every other quest mutation:
   * the caller is authorized, and the ASSIGNEE is the one being checked.
   */
  describe("the membership gate on the target", () => {
    it("refuses a user who is not a member of the project", async () => {
      const { owner, quest } = await setupProject();
      const stranger = await makeUser();

      await expect(
        ctx.quests.assignQuest.fetch(
          { params: { id: quest.id }, body: { userId: stranger.id } },
          { user: owner },
        ),
      ).rejects.toThrow();
    });

    it("refuses a member whose rank cannot work quests, a viewer (#Q3648)", async () => {
      const { owner, projectId, quest } = await setupProject();
      const viewer = await makeUser();
      // `viewer` is a default rank, seeded by `createProject` (#Q3661).
      await createTestMemberByProjectId(ctx.alepha, projectId, viewer.id, {
        rank: "viewer",
      });

      await expect(
        ctx.quests.assignQuest.fetch(
          { params: { id: quest.id }, body: { userId: viewer.id } },
          { user: owner },
        ),
      ).rejects.toThrow("quest:update");

      // And the picker is told who can be assigned.
      const users = (
        await ctx.projects.getProjectUsers.fetch(
          { params: { id: projectId }, query: { assignable: true } },
          { user: owner },
        )
      ).data;
      expect(users.find((it) => it.id === viewer.id)?.assignable).toBe(false);
      expect(users.find((it) => it.id === owner.id)?.assignable).toBe(true);
    });

    it("leaves the quest untouched when it refuses", async () => {
      const { owner, quest } = await setupProject();
      const stranger = await makeUser();

      await ctx.quests.assignQuest
        .fetch(
          { params: { id: quest.id }, body: { userId: stranger.id } },
          { user: owner },
        )
        .catch(() => null);

      const stored = await ctx.repos.quests.getOne({
        where: { id: { eq: quest.id } },
      });
      expect(stored.acceptedBy).toBeFalsy();
    });
  });

  /**
   * Neither a running timer nor a reminder may travel with the quest —
   * silently inheriting either was the thing the quest called out.
   */
  describe("what does not travel with the quest", () => {
    it("stops a running timer, so the new assignee is not billed for the old one's work", async () => {
      const { owner, projectId, quest } = await setupProject();
      const other = await addMember(projectId);

      await ctx.repos.quests.updateById(quest.id, {
        acceptedBy: owner.id,
        acceptedAt: ctx.dt.nowISOString(),
        timerSessions: [{ startedAt: ctx.dt.nowISOString() }],
      });

      await ctx.quests.assignQuest.fetch(
        { params: { id: quest.id }, body: { userId: other.id } },
        { user: owner },
      );

      const stored = await ctx.repos.quests.getOne({
        where: { id: { eq: quest.id } },
      });
      expect(stored.timerSessions.at(-1)?.stoppedAt).toBeTruthy();
    });

    it("clears the reminder, so nobody is emailed about work that is no longer theirs", async () => {
      const { owner, projectId, quest } = await setupProject();
      const other = await addMember(projectId);

      await ctx.repos.quests.updateById(quest.id, {
        acceptedBy: owner.id,
        acceptedAt: ctx.dt.nowISOString(),
        reminderInterval: "daily",
        reminderNextAt: ctx.dt.nowISOString(),
      });

      await ctx.quests.assignQuest.fetch(
        { params: { id: quest.id }, body: { userId: other.id } },
        { user: owner },
      );

      const stored = await ctx.repos.quests.getOne({
        where: { id: { eq: quest.id } },
      });
      expect(stored.reminderInterval).toBeFalsy();
      expect(stored.reminderNextAt).toBeFalsy();
    });
  });

  /**
   * #E196: the assignee is a fact of its own, apart from the start.
   * Assigning sets who owns the quest; accepting starts it and is the one
   * gated step.
   */
  describe("assigned is not started (#E196)", () => {
    const createQuest = async (
      user: { id: string; roles: string[] },
      projectId: number,
      title: string,
      dependsOn?: number,
    ) =>
      (
        await ctx.quests.createQuest.fetch(
          {
            body: {
              title,
              description: "<p>x</p>",
              area: "core",
              priority: "medium",
              projectId,
              objectives: [],
              ...(dependsOn != null ? { dependsOn } : {}),
            },
          },
          { user },
        )
      ).data;

    const stored = (id: number) =>
      ctx.repos.quests.getOne({ where: { id: { eq: id } } });

    it("accepting an unassigned todo quest starts it and assigns the caller", async () => {
      const { owner, quest } = await setupProject();

      const res = await ctx.quests.acceptQuest.fetch(
        { params: { id: quest.id } },
        { user: owner },
      );

      expect(res.data.acceptedBy).toBe(owner.id);
      expect(res.data.acceptedAt).toBeTruthy();
      expect(res.data.metadata.status).toBe("in_progress");
    });

    it("assigns a quest whose predecessor is open, and accept waits for the predecessor", async () => {
      const { owner, projectId, quest: first } = await setupProject();
      const other = await addMember(projectId);
      const second = await createQuest(owner, projectId, "After", first.id);

      const res = await ctx.quests.assignQuest.fetch(
        { params: { id: second.id }, body: { userId: other.id } },
        { user: owner },
      );
      expect(res.data.metadata.status).toBe("todo");
      expect(res.data.acceptedBy).toBe(other.id);
      expect(res.data.acceptedAt).toBeFalsy();
      expect(res.data.kanbanColumn).toBeFalsy();

      await expect(
        ctx.quests.acceptQuest.fetch(
          { params: { id: second.id } },
          { user: other },
        ),
      ).rejects.toThrow(/blocked|predecessor|#Q/i);

      await ctx.quests.acceptQuest.fetch(
        { params: { id: first.id } },
        { user: owner },
      );
      await ctx.quests.completeQuest.fetch(
        { params: { id: first.id }, body: {} },
        { user: owner },
      );
      const started = await ctx.quests.acceptQuest.fetch(
        { params: { id: second.id } },
        { user: other },
      );
      expect(started.data.metadata.status).toBe("in_progress");
      expect(started.data.acceptedBy).toBe(other.id);
    });

    it("writes an assigned row that started nothing", async () => {
      const { owner, projectId, quest } = await setupProject();
      const other = await addMember(projectId);

      await ctx.quests.assignQuest.fetch(
        { params: { id: quest.id }, body: { userId: other.id } },
        { user: owner },
      );

      const entry = (await stored(quest.id)).history.at(-1);
      expect(entry?.action).toBe("assigned");
      expect(entry?.targetUserId).toBe(other.id);
      expect(entry?.started).toBe(false);
    });

    it("refuses to accept a quest assigned to somebody else, naming them and the takeover", async () => {
      const { owner, projectId, quest } = await setupProject();
      const other = await addMember(projectId);
      await ctx.quests.assignQuest.fetch(
        { params: { id: quest.id }, body: { userId: other.id } },
        { user: owner },
      );

      const call = ctx.quests.acceptQuest.fetch(
        { params: { id: quest.id } },
        { user: owner },
      );
      await expect(call).rejects.toThrow(/assigned to/i);
      await expect(call).rejects.toThrow(/assign it to yourself/i);
      expect((await stored(quest.id)).acceptedAt).toBeFalsy();

      // The takeover: assign to yourself, then accept.
      await ctx.quests.assignQuest.fetch(
        { params: { id: quest.id }, body: { userId: owner.id } },
        { user: owner },
      );
      const res = await ctx.quests.acceptQuest.fetch(
        { params: { id: quest.id } },
        { user: owner },
      );
      expect(res.data.acceptedBy).toBe(owner.id);
      expect(res.data.metadata.status).toBe("in_progress");
    });

    it("starts a quest assigned to the caller when they accept it, keeping their reminder", async () => {
      const { owner, projectId, quest } = await setupProject();
      const other = await addMember(projectId);
      await ctx.quests.assignQuest.fetch(
        { params: { id: quest.id }, body: { userId: other.id } },
        { user: owner },
      );
      await ctx.repos.quests.updateById(quest.id, {
        reminderInterval: "daily",
        reminderNextAt: ctx.dt.nowISOString(),
      });

      const res = await ctx.quests.acceptQuest.fetch(
        { params: { id: quest.id } },
        { user: other },
      );

      expect(res.data.acceptedBy).toBe(other.id);
      expect(res.data.metadata.status).toBe("in_progress");
      expect(res.data.reminderInterval).toBe("daily");
    });

    it("reassigns an in-progress quest and keeps its start", async () => {
      const { owner, projectId, quest } = await setupProject();
      const other = await addMember(projectId);
      const accepted = await ctx.quests.acceptQuest.fetch(
        { params: { id: quest.id } },
        { user: owner },
      );

      const res = await ctx.quests.assignQuest.fetch(
        { params: { id: quest.id }, body: { userId: other.id } },
        { user: owner },
      );

      expect(res.data.metadata.status).toBe("in_progress");
      expect(res.data.acceptedAt).toBe(accepted.data.acceptedAt);
      expect((await stored(quest.id)).history.at(-1)?.started).toBeUndefined();
    });

    it("unshelves a shelved quest to todo, assigned and not started", async () => {
      const { owner, projectId, quest } = await setupProject();
      const other = await addMember(projectId);
      await ctx.quests.shelveQuest.fetch(
        { params: { id: quest.id } },
        { user: owner },
      );

      const res = await ctx.quests.assignQuest.fetch(
        { params: { id: quest.id }, body: { userId: other.id } },
        { user: owner },
      );

      expect(res.data.metadata.status).toBe("todo");
      expect(res.data.acceptedBy).toBe(other.id);
      expect(res.data.shelvedAt).toBeFalsy();
    });

    it("shelving an assigned todo quest clears its assignee", async () => {
      const { owner, projectId, quest } = await setupProject();
      const other = await addMember(projectId);
      await ctx.quests.assignQuest.fetch(
        { params: { id: quest.id }, body: { userId: other.id } },
        { user: owner },
      );

      const res = await ctx.quests.shelveQuest.fetch(
        { params: { id: quest.id } },
        { user: owner },
      );

      expect(res.data.metadata.status).toBe("shelved");
      expect(res.data.acceptedBy).toBeFalsy();
    });

    it("unassigning an assigned todo quest frees it", async () => {
      const { owner, projectId, quest } = await setupProject();
      const other = await addMember(projectId);
      await ctx.quests.assignQuest.fetch(
        { params: { id: quest.id }, body: { userId: other.id } },
        { user: owner },
      );

      const res = await ctx.quests.unassignQuest.fetch(
        { params: { id: quest.id } },
        { user: owner },
      );

      expect(res.data.metadata.status).toBe("todo");
      expect(res.data.acceptedBy).toBeFalsy();
      expect((await stored(quest.id)).history.at(-1)?.action).toBe(
        "unassigned",
      );
    });

    it("unassigning with keepAssignee clears only the start, keeping the assignee and reminder", async () => {
      const { owner, quest } = await setupProject();
      await ctx.quests.acceptQuest.fetch(
        { params: { id: quest.id } },
        { user: owner },
      );
      await ctx.repos.quests.updateById(quest.id, {
        reminderInterval: "daily",
        reminderNextAt: ctx.dt.nowISOString(),
        timerSessions: [{ startedAt: ctx.dt.nowISOString() }],
      });

      const res = await ctx.quests.unassignQuest.fetch(
        { params: { id: quest.id }, query: { keepAssignee: true } },
        { user: owner },
      );

      expect(res.data.metadata.status).toBe("todo");
      expect(res.data.acceptedBy).toBe(owner.id);
      expect(res.data.acceptedAt).toBeFalsy();
      expect(res.data.kanbanColumn).toBeFalsy();
      expect(res.data.reminderInterval).toBe("daily");
      const row = await stored(quest.id);
      expect(row.timerSessions.at(-1)?.stoppedAt).toBeTruthy();
      expect(row.history.at(-1)?.action).toBe("stopped");
    });

    it("refuses keepAssignee on a quest nobody started", async () => {
      const { owner, projectId, quest } = await setupProject();
      const other = await addMember(projectId);
      await ctx.quests.assignQuest.fetch(
        { params: { id: quest.id }, body: { userId: other.id } },
        { user: owner },
      );

      await expect(
        ctx.quests.unassignQuest.fetch(
          { params: { id: quest.id }, query: { keepAssignee: true } },
          { user: owner },
        ),
      ).rejects.toThrow(/not started/i);
    });

    it("the assignee filter returns an assigned todo quest, by id and as me", async () => {
      const { owner, projectId, quest } = await setupProject();
      const other = await addMember(projectId);
      await createQuest(owner, projectId, "Nobody's");
      await ctx.quests.assignQuest.fetch(
        { params: { id: quest.id }, body: { userId: other.id } },
        { user: owner },
      );

      const byId = await ctx.quests.getQuests.fetch(
        { params: { projectId }, query: { assignee: other.id } },
        { user: owner },
      );
      expect(byId.data.content.map((q) => q.id)).toEqual([quest.id]);

      const mine = await ctx.quests.getQuests.fetch(
        { params: { projectId }, query: { assignee: "me" } },
        { user: other },
      );
      expect(mine.data.content.map((q) => q.id)).toEqual([quest.id]);
    });
  });
});
