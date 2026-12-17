import { ProjectController } from "@lore/core/api";
import { Alepha, RuntimeRulesProvider, RuntimeViolationRecorder } from "alepha";
import { AlephaApiUsers, UserService } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { AlephaMcp } from "alepha/mcp";
import { $repository, AlephaOrm } from "alepha/orm";
import {
  AlephaSecurity,
  ResourceGateMemoProvider,
  currentUserAtom,
} from "alepha/security";
import { AlephaServer } from "alepha/server";
import { AlephaFake } from "alepha/testing/faker";
import { afterEach, beforeEach, describe, it } from "vitest";

import { quests } from "../src/api/entities/quests.ts";
import { LorePlanApi, QuestController } from "../src/api/index.ts";
import { LorePlanMcp, QuestTools } from "../src/mcp/index.ts";
import { WorkTestEntities } from "../src/testing/index.ts";

class QuestRepo {
  public readonly quests = $repository(quests);
}

/**
 * Project quest tag listing (#Q5370): distinct sorted tags unpacked in the
 * database without reading every quest row, staying accurate across create,
 * tag update and soft-delete, and breaking no runtime rule past 1,000 quests.
 */
describe("QuestController.listQuestTags", () => {
  let alepha: Alepha;
  let owner: { id: string; roles: string[] };

  beforeEach(async () => {
    alepha = Alepha.create({
      env: { LOG_LEVEL: "error", SERVER_PORT: 0, DATABASE_URL: ":memory:" },
    });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    alepha.with(AlephaFake);
    alepha.with(AlephaMcp);
    alepha.with(LorePlanApi);
    alepha.with(LorePlanMcp);
    alepha.inject(WorkTestEntities);
    alepha.inject(QuestRepo);
    alepha.inject(RuntimeViolationRecorder);
    await alepha.start();

    const created = await alepha
      .inject(UserService)
      .createUser({ username: "tag-owner" });
    owner = { id: created.id, roles: ["user"] };
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const asOwner = <R>(fn: () => R): R =>
    alepha.context.run(() => {
      alepha.store.set(currentUserAtom, owner);
      alepha.context.set(
        ResourceGateMemoProvider.KEY,
        new Map<string, Promise<unknown>>(),
      );
      return fn();
    });

  const createProject = (title: string) =>
    asOwner(() =>
      alepha.inject(ProjectController).createProject({
        body: { title, capabilities: [{ key: "plan" }] },
      }),
    );

  const createQuest = (projectId: number, title: string, tags: string[]) =>
    asOwner(() =>
      alepha.inject(QuestController).createQuest({
        body: {
          projectId,
          title,
          description: "",
          area: "core",
          priority: "medium",
          objectives: [],
          attachments: [],
          tags,
        },
      }),
    );

  const request = <T>(route: string, fn: () => Promise<T>) =>
    alepha.inject(RuntimeRulesProvider).runUnit({ kind: "request", route }, fn);

  it("stays accurate across quest create, tag update, soft-delete and other projects", async ({
    expect,
  }) => {
    const project = await createProject("Tags Alpha");
    const other = await createProject("Tags Beta");
    const controller = alepha.inject(QuestController);

    expect(
      (
        await controller.listQuestTags.fetch(
          { query: { projectId: project.id } },
          { user: owner },
        )
      ).data,
    ).toEqual([]);

    const first = await createQuest(project.id, "First", ["perf", "bug"]);
    const second = await createQuest(project.id, "Second", ["bug", "alpha"]);
    await createQuest(other.id, "Other", ["foreign"]);

    expect(
      (
        await controller.listQuestTags.fetch(
          { query: { projectId: project.id } },
          { user: owner },
        )
      ).data,
    ).toEqual(["alpha", "bug", "perf"]);

    // Updating tags replaces the old exclusive tag with the new one.
    await asOwner(() =>
      controller.updateQuestById({
        params: { id: first.id },
        body: { tags: ["bug", "ui"] },
      }),
    );
    expect(
      (
        await controller.listQuestTags.fetch(
          { query: { projectId: project.id } },
          { user: owner },
        )
      ).data,
    ).toEqual(["alpha", "bug", "ui"]);

    // Soft-deleting the only quest carrying `alpha` removes it from the list.
    await asOwner(() => controller.deleteQuest({ params: { id: second.id } }));
    expect(
      (
        await controller.listQuestTags.fetch(
          { query: { projectId: project.id } },
          { user: owner },
        )
      ).data,
    ).toEqual(["bug", "ui"]);
  });

  it("breaks no runtime rule on listQuestTags and quest_tags past 1,000 quests", async ({
    expect,
  }) => {
    const project = await createProject("Tags Scale");
    const first = await createQuest(project.id, "Seed", ["perf", "bug"]);

    const repo = alepha.inject(QuestRepo).quests;
    const template = await repo.getById(first.id);
    const { id: _id, createdAt: _c, updatedAt: _u, ...rest } = template;
    const palette = ["alpha", "bug", "chore", "feat", "perf", "ui"];
    await repo.createMany(
      Array.from({ length: 1100 }, (_, i) => ({
        ...rest,
        shortId: first.shortId + 1 + i,
        title: `Quest ${i}`,
        tags: [palette[i % palette.length], palette[(i + 1) % palette.length]],
      })) as never,
    );

    const violations = alepha.inject(RuntimeViolationRecorder);
    const controller = alepha.inject(QuestController);
    const tools = alepha.inject(QuestTools);
    violations.clear();

    const httpTags = await request("/api/listQuestTags", () =>
      controller.listQuestTags.fetch(
        { query: { projectId: project.id } },
        { user: owner },
      ),
    );
    expect(httpTags.data).toEqual(palette);

    const mcpTags = await request("/mcp", () =>
      asOwner(() => tools.quest_tags.execute({ project: project.id })),
    );
    expect(mcpTags.tags).toEqual(palette);

    violations.expectNone();
  });
});
