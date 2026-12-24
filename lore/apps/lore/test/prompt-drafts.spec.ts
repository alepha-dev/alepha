import { type ProjectEvent, PromptRegistry } from "@lore/core/api";
import { LoreMcpIdentity } from "@lore/core/mcp";
import { createTestProject } from "@lore/core/testing";
import { PlanPrompts, ReleaseController } from "@lore/plan/api";
import { QuestTools } from "@lore/plan/mcp";
import { createTestEpic, createTestQuest } from "@lore/plan/testing";
import { PromptController } from "@lore/prompts/api";
import { Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { AlephaMcp } from "alepha/mcp";
import { AlephaOrm } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { AlephaSecurity, currentUserAtom } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import { bootLore } from "./fixtures/bootLore.ts";
import { TestEntityRepositories } from "./fixtures/entities.ts";

/**
 * The prompts and the draft (#Q4381, epic #E178): a work prompt files what
 * it finds in passing as a draft, the epic review says an epic's quests are
 * drafts until it is ready, a run of loose quests never takes a draft, and
 * no prompt nor the MCP server instructions describe hidden quests.
 */
describe("prompts and drafts", () => {
  let alepha: Alepha;
  let prompts: PromptController;
  let plan: PlanPrompts;
  let questTools: QuestTools;
  let project: Awaited<ReturnType<typeof createTestProject>>;
  let owner: UserAccountToken;
  let entities: TestEntityRepositories;

  beforeEach(async () => {
    alepha = Alepha.create({
      env: { LOG_LEVEL: "error", SERVER_PORT: 0, DATABASE_URL: ":memory:" },
    });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    alepha.with(AlephaMcp);
    bootLore(alepha, ["api", "mcp"]);
    entities = alepha.inject(TestEntityRepositories);
    prompts = alepha.inject(PromptController);
    plan = alepha.inject(PlanPrompts);
    questTools = alepha.inject(QuestTools);
    await alepha.start();
    project = await createTestProject(alepha, { title: "Acme" });
    owner = { id: project.createdBy!, roles: ["user"] };
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const render = async (name: string, args: Record<string, string> = {}) =>
    (
      await prompts.renderPrompt.run(
        { params: { projectId: project.id, name }, body: { args } },
        { user: owner },
      )
    ).text;

  const OLD_MODEL = [
    "hidden",
    "includeDrafts",
    "out of the backlog",
    "backlog gate",
  ];

  describe("a run of loose quests", () => {
    it("takes the to-do quest and never the draft, with one of each", async ({
      expect,
    }) => {
      const draft = await createTestQuest(alepha, project, {
        title: "A draft",
        draftAt: new Date().toISOString(),
      });
      const event = (shortId: number) =>
        ({
          projectId: project.id,
          subjectKind: "quest",
          subjectId: String(shortId),
        }) as ProjectEvent;

      // A draft alone plans no run, and its own event is not heard.
      expect(await plan.looseQuests(project.id)).toBe(false);
      expect(await plan.looseQuestEvent(event(draft.shortId))).toBe(false);

      const todo = await createTestQuest(alepha, project, { title: "To do" });
      expect(await plan.looseQuests(project.id)).toBe(true);
      expect(await plan.looseQuestEvent(event(todo.shortId))).toBe(true);

      // The list the prompt has the run take: `quest_list` with status
      // "todo". The draft is not on it.
      const listed = (await alepha.context.run(() => {
        alepha.store.set(currentUserAtom, owner);
        return questTools.quest_list.execute({
          project: project.id,
          status: "todo",
        });
      })) as { quests: Array<{ shortId: number; status: string }> };
      expect(listed.quests.map((it) => it.shortId)).toEqual([todo.shortId]);

      const text = await render("work-loose-quests");
      expect(text).toContain('Call `quest_list` with status "todo"');
      expect(text).toContain(
        "Only `todo` quests are taken: a `draft` is never on the list, nor accepted, until it is marked ready.",
      );
    });
  });

  describe("a quest assigned to somebody (#E196)", () => {
    it("plans no run of loose quests, nor of an epic, and its event is not heard", async ({
      expect,
    }) => {
      const event = (shortId: number) =>
        ({
          projectId: project.id,
          subjectKind: "quest",
          subjectId: String(shortId),
        }) as ProjectEvent;
      const planned = await createTestQuest(alepha, project, {
        title: "Planned",
        acceptedBy: owner.id,
      });
      const epic = await createTestEpic(alepha, project, { status: "ready" });
      await createTestQuest(alepha, project, {
        title: "Epic, planned",
        epicId: epic.id,
        acceptedBy: owner.id,
      });

      expect(await plan.looseQuests(project.id)).toBe(false);
      expect(await plan.looseQuestEvent(event(planned.shortId))).toBe(false);
      expect(await plan.workableEpics(project.id)).toBe(false);
    });
  });

  describe("a quest whose release waits for another (#Q6321)", () => {
    it("plans no run of loose quests, of an epic nor of the quest, until the other is published", async ({
      expect,
    }) => {
      const releases = alepha.inject(ReleaseController);
      const create = (tag: string, dependsOn?: number) =>
        releases.createRelease(
          { params: { projectId: project.id }, body: { tag, dependsOn } },
          { user: owner },
        );
      const first = await create("1.1.0");
      const second = await create("1.2.0", first.id);
      const loose = await createTestQuest(alepha, project, {
        title: "Loose",
        releaseId: second.id,
      });
      const epic = await createTestEpic(alepha, project, {
        status: "ready",
        releaseId: second.id,
      });
      await createTestQuest(alepha, project, {
        title: "Under the epic",
        epicId: epic.id,
      });
      const event = {
        projectId: project.id,
        subjectKind: "quest",
        subjectId: String(loose.shortId),
      } as ProjectEvent;
      const refusal = (type: "quest" | "epic", value: string, prompt: string) =>
        alepha.inject(PromptRegistry).arg(type)!.triggerRefusal!(
          project.id,
          value,
          prompt,
        );
      const why = "release 1.2.0 depends on 1.1.0, which is not published";

      expect(await plan.looseQuests(project.id)).toBe(false);
      expect(await plan.looseQuestEvent(event)).toBe(false);
      expect(await plan.workableEpics(project.id)).toBe(false);
      expect(
        await refusal("quest", String(loose.shortId), "work-quest"),
      ).toContain(why);
      // A prompt that does not accept the quest may still read it.
      expect(
        await refusal("quest", String(loose.shortId), "size-a-quest"),
      ).toBeUndefined();
      expect(await refusal("epic", String(epic.number), "work-epic")).toContain(
        why,
      );
      expect(
        await refusal("epic", String(epic.number), "review-epic"),
      ).toBeUndefined();

      // A quest of the epic that ships in the first release can be worked.
      const early = await createTestQuest(alepha, project, {
        title: "Early",
        epicId: epic.id,
        releaseId: first.id,
      });
      expect(await plan.workableEpics(project.id)).toBe(true);
      expect(
        await refusal("epic", String(epic.number), "work-epic"),
      ).toBeUndefined();
      await entities.quests.deleteById(early.id);

      await releases.publishRelease(
        { params: { id: first.id }, body: {} },
        { user: owner },
      );
      expect(await plan.looseQuests(project.id)).toBe(true);
      expect(await plan.looseQuestEvent(event)).toBe(true);
      expect(await plan.workableEpics(project.id)).toBe(true);
      expect(
        await refusal("quest", String(loose.shortId), "work-quest"),
      ).toBeUndefined();
    });

    it("tells the three work prompts to leave it out", async ({ expect }) => {
      const quest = await createTestQuest(alepha, project, { title: "Work" });
      const epic = await createTestEpic(alepha, project, { status: "ready" });
      const texts = [
        await render("work-loose-quests"),
        await render("work-quest", { quest: `#Q${quest.shortId}` }),
        await render("work-epic", { epic: `#E${epic.number}` }),
      ];
      for (const text of texts) expect(text).toContain("`waitsForRelease`");
    });
  });

  describe("the work prompts", () => {
    it("file a follow-up found in passing as a quest to do, tagged when it waits on a person (#Q4809)", async ({
      expect,
    }) => {
      const quest = await createTestQuest(alepha, project, { title: "Work" });
      const epic = await createTestEpic(alepha, project, { status: "ready" });

      const workQuest = await render("work-quest", {
        quest: `#Q${quest.shortId}`,
      });
      const workEpic = await render("work-epic", { epic: `#E${epic.number}` });
      const loose = await render("work-loose-quests");

      expect(workQuest).toContain(
        'a problem or a follow-up found in passing, which this run will not take, is filed as a quest to do ("Work found in passing", below).',
      );
      expect(workEpic).toContain(
        'is filed as a loose quest to do, with no `epic_number` ("Work found in passing", below).',
      );
      // Each carries the rule, its two tags, and no draft (#Q4809).
      for (const text of [workQuest, workEpic, loose]) {
        expect(text).toContain("## Work found in passing");
        expect(text).toContain("Tag it `needs-answer`");
        expect(text).toContain("Tag it `needs-human`");
        expect(text).not.toContain("draft: true");
      }
      // The frozen quest set still holds: nothing new goes into the epic.
      expect(workEpic).toContain("never a new quest in it");
      expect(loose).toContain(
        'A problem or a follow-up you find in passing is not part of it either: file it as a quest to do ("Work found in passing", below), and it waits for the next run.',
      );
    });

    it("keep feedback and triage filing to-do quests", async ({ expect }) => {
      const list = await prompts.listPrompts.run(
        { params: { projectId: project.id } },
        { user: owner },
      );
      const byName = Object.fromEntries(list.items.map((it) => [it.name, it]));
      for (const name of ["work-feedback", "triage"]) {
        expect(byName[name]!.text).not.toContain("draft: true");
      }
    });
  });

  describe("the epic review", () => {
    it("says an epic's quests are drafts until it is ready, with nothing to do one by one", async ({
      expect,
    }) => {
      const epic = await createTestEpic(alepha, project, { status: "draft" });

      const text = await render("review-epic", { epic: `#E${epic.number}` });

      expect(text).toContain(
        "The epic's quests are drafts while it is a `draft`, and become to do together when the owner marks it ready: nothing is to be done to them one by one, and a quest filed into it while it is a draft is a draft too.",
      );
    });
  });

  describe("the old model", () => {
    it("is in no built-in prompt and not in the MCP server instructions", async ({
      expect,
    }) => {
      const list = await prompts.listPrompts.run(
        { params: { projectId: project.id } },
        { user: owner },
      );
      for (const prompt of list.items) {
        for (const words of OLD_MODEL) {
          expect(
            prompt.text.includes(words),
            `${prompt.name} says "${words}"`,
          ).toBe(false);
        }
      }

      const instructions = alepha.inject(LoreMcpIdentity).instructions;
      for (const words of OLD_MODEL) {
        expect(instructions).not.toContain(words);
      }
      expect(instructions).toContain(
        "Work you find in passing and do not take now is filed as a quest to do (quest_create without draft)",
      );
    });
  });
});
