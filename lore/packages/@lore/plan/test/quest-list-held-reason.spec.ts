import { ProjectController } from "@lore/core/api";
import { comments } from "@lore/core/schemas";
import { ReadCounter } from "@lore/core/testing";
import { Alepha } from "alepha";
import { AlephaApiUsers, UserService } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { AlephaFake } from "alepha/testing/faker";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  LorePlanApi,
  QuestCommentController,
  QuestController,
} from "../src/api/index.ts";
import { quests as questRows } from "../src/schemas/index.ts";
import { createTestMemberByProjectId } from "../src/testing/index.ts";

class Rows {
  comments = $repository(comments);
  quests = $repository(questRows);
}

/**
 * The quest list says why a held quest is held (#Q6517): the comment
 * `holdQuest` wrote, found by its author and its time since nothing links the
 * two.
 */
describe("The reason of a held quest in the quest list", () => {
  let alepha: Alepha;
  let quests: QuestController;
  let discussion: QuestCommentController;
  let rows: Rows;
  let reads: ReadCounter;
  let projectId: number;
  let owner: { id: string; roles: string[] };

  beforeEach(async () => {
    alepha = Alepha.create({
      env: { LOG_LEVEL: "error", SERVER_PORT: 0, DATABASE_URL: ":memory:" },
    })
      .with(AlephaOrm)
      .with(AlephaServer)
      .with(AlephaSecurity)
      .with(AlephaEmail)
      .with(AlephaApiUsers)
      .with(AlephaFake)
      .with(LorePlanApi)
      .with(ReadCounter);
    rows = alepha.inject(Rows);
    reads = alepha.inject(ReadCounter);
    quests = alepha.inject(QuestController);
    discussion = alepha.inject(QuestCommentController);
    await alepha.start();
    owner = await member("owner");
    const project = await alepha
      .inject(ProjectController)
      .createProject.fetch({ body: { title: "Held" } }, { user: owner });
    projectId = project.data.id;
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const member = async (username: string) => {
    const user = await alepha.inject(UserService).createUser({ username });
    return { id: user.id, roles: ["user"] };
  };

  const quest = async (title: string) => {
    const created = await quests.createQuest.fetch(
      {
        body: {
          projectId,
          title,
          description: "",
          area: "core",
          priority: "medium",
          objectives: [],
        },
      },
      { user: owner },
    );
    return created.data.id;
  };

  const hold = async (id: number, reason: string, user = owner) => {
    await quests.holdQuest.fetch(
      { params: { id }, body: { reason } },
      { user },
    );
  };

  const say = async (id: number, body: string, user = owner) => {
    const comment = await discussion.createQuestComment.fetch(
      { params: { id }, body: { body } },
      { user },
    );
    return comment.data.id;
  };

  const list = async () => {
    const page = await quests.getQuests.fetch(
      { params: { projectId }, query: { size: 100 } },
      { user: owner },
    );
    return new Map(page.data.content.map((it) => [it.id, it.metadata]));
  };

  it("carries the reason of each held quest, and of no other", async () => {
    const first = await quest("Waits for a release");
    const second = await quest("Waits for an answer");
    const open = await quest("Being worked");
    await hold(first, "Waiting for 1.8.0");
    await hold(second, "Waiting for the owner");
    await say(open, "Not a reason");

    const metadata = await list();

    expect(metadata.get(first)).toMatchObject({
      status: "on_hold",
      heldReason: "Waiting for 1.8.0",
    });
    expect(metadata.get(second)?.heldReason).toBe("Waiting for the owner");
    expect(metadata.get(open)).not.toHaveProperty("heldReason");
  });

  it("keeps the reason when people talk before and under the hold", async () => {
    const other = await member("other");
    await createTestMemberByProjectId(alepha, projectId, other.id);
    const id = await quest("Discussed");
    const before = await say(id, "Said before the hold");
    await rows.comments.updateById(before, {
      createdAt: alepha
        .inject(DateTimeProvider)
        .now()
        .subtract(1, "minute")
        .toISOString(),
    });
    await hold(id, "The reason");
    await say(id, "Someone else answers", other);
    await say(id, "The holder goes on");

    expect((await list()).get(id)?.heldReason).toBe("The reason");
  });

  it("answers the reason of the hold in force, once held again", async () => {
    const id = await quest("Held twice");
    await hold(id, "The first reason");
    const [first] = await rows.comments.findMany({
      where: { subjectId: { eq: id } },
    });
    await rows.comments.updateById(first.id, {
      createdAt: alepha
        .inject(DateTimeProvider)
        .now()
        .subtract(1, "day")
        .toISOString(),
    });
    await quests.unholdQuest.fetch({ params: { id } }, { user: owner });
    expect((await list()).get(id)).not.toHaveProperty("heldReason");

    await hold(id, "The second reason");
    expect((await list()).get(id)?.heldReason).toBe("The second reason");
  });

  it("says nothing when the reason was deleted, whatever its holder wrote since", async () => {
    const id = await quest("Reason deleted");
    await hold(id, "The reason");
    const [reason] = await rows.comments.findMany({
      where: { subjectId: { eq: id } },
    });
    await discussion.deleteQuestComment.fetch(
      { params: { id: reason.id } },
      { user: owner },
    );
    const later = await say(id, "Written an hour later");
    await rows.comments.updateById(later, {
      createdAt: alepha
        .inject(DateTimeProvider)
        .now()
        .add(1, "hour")
        .toISOString(),
    });

    const metadata = (await list()).get(id);
    expect(metadata?.status).toBe("on_hold");
    expect(metadata).not.toHaveProperty("heldReason");
  });

  it("says nothing once the account that held it is removed", async () => {
    const id = await quest("Holder gone");
    await hold(id, "The reason");
    // What the foreign key does when the user is deleted.
    await rows.quests.updateById(id, { heldBy: null as never });

    const metadata = (await list()).get(id);
    expect(metadata?.status).toBe("on_hold");
    expect(metadata).not.toHaveProperty("heldReason");
  });

  it("cuts a long reason", async () => {
    const id = await quest("Long");
    await hold(id, "long ".repeat(1_000));

    expect((await list()).get(id)?.heldReason).toHaveLength(500);
  });

  it("reads every reason in one query, and in none when no quest is held", async () => {
    const ids = [await quest("One"), await quest("Two"), await quest("Three")];
    reads.reset();
    await list();
    expect(reads.of("comments")).toBe(0);

    for (const id of ids) await hold(id, `Reason ${id}`);
    reads.reset();
    const metadata = await list();
    expect(ids.map((id) => metadata.get(id)?.heldReason)).toEqual(
      ids.map((id) => `Reason ${id}`),
    );
    expect(reads.of("comments")).toBe(1);
  });
});
