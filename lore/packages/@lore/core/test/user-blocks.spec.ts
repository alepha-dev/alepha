import { Alepha } from "alepha";
import { AlephaApiUsers, users } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer, HttpError } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  LoreCoreApi,
  MentionEvents,
  projectEvents,
  UserBlockController,
} from "../src/api/index.ts";
import { userBlocks } from "../src/schemas/index.ts";
import {
  CoreTestEntities,
  createTestMemberByProjectId,
  createTestProject,
} from "../src/testing/index.ts";

class Rows {
  users = $repository(users);
  blocks = $repository(userBlocks);
  events = $repository(projectEvents);
}

interface Person {
  id: string;
  roles: string[];
}

/**
 * Blocking a person (#Q6166): the list one account keeps, and the mentions
 * it stops, in every project.
 */
describe("blocking a person", () => {
  let alepha: Alepha;
  let rows: Rows;
  let blocks: UserBlockController;
  let projectId: number;
  let ada: Person;
  let brook: Person;
  let stranger: Person;

  const person = async (name: string): Promise<Person> => {
    const row = await rows.users.create({
      username: name,
      email: `${name}@example.com`,
      firstName: name,
      roles: ["user"],
    });
    return { id: row.id, roles: ["user"] };
  };

  beforeEach(async () => {
    alepha = Alepha.create({
      env: { LOG_LEVEL: "error", DATABASE_URL: ":memory:" },
    });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    alepha.with(LoreCoreApi);
    alepha.inject(CoreTestEntities);
    rows = alepha.inject(Rows);
    blocks = alepha.inject(UserBlockController);
    await alepha.start();
    projectId = (await createTestProject(alepha)).id;
    ada = await person("ada");
    brook = await person("brook");
    stranger = await person("casey");
    await createTestMemberByProjectId(alepha, projectId, ada.id);
    await createTestMemberByProjectId(alepha, projectId, brook.id);
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const status = async (call: Promise<unknown>): Promise<number> => {
    try {
      await call;
      return 200;
    } catch (error) {
      if (error instanceof HttpError) return error.status;
      throw error;
    }
  };

  const block = (user: Person, userId: string) =>
    blocks.blockUser.fetch({ params: { userId } }, { user });

  const unblock = (user: Person, userId: string) =>
    blocks.unblockUser.fetch({ params: { userId } }, { user });

  const listed = async (user: Person) =>
    (await blocks.listBlockedUsers.fetch({}, { user })).data.items;

  const mention = (memberId: string, authorId: string, agent = false) =>
    alepha.inject(MentionEvents).emit({
      projectId,
      projectTitle: "Acme",
      memberId,
      authorId,
      authorName: "Somebody",
      agent,
      reference: "#Q1",
      title: "A quest",
      href: "/acme/quests/1",
      excerpt: "Hello",
      source: "comment:1",
      deferred: true,
    });

  const told = async () =>
    (await rows.events.findMany({ where: { name: { eq: "mention" } } })).map(
      (it) => it.fields.member_id,
    );

  it("lists who the caller blocked, to them alone and without an email", async ({
    expect,
  }) => {
    await block(ada, brook.id);
    await block(ada, brook.id);

    const items = await listed(ada);
    expect(items.map((it) => it.id)).toEqual([brook.id]);
    expect(items[0]!.firstName).toBe("brook");
    expect(items[0]).not.toHaveProperty("email");
    expect(await listed(brook)).toEqual([]);

    await unblock(ada, brook.id);
    expect(await listed(ada)).toEqual([]);
    // Again, and nothing to undo.
    expect(await status(unblock(ada, brook.id))).toBe(200);
  });

  it("refuses oneself, and hides whether somebody of no shared project exists", async ({
    expect,
  }) => {
    expect(await status(block(ada, ada.id))).toBe(400);
    expect(await status(block(ada, stranger.id))).toBe(404);
    expect(await status(block(ada, crypto.randomUUID()))).toBe(404);
    expect(await listed(ada)).toEqual([]);
  });

  it("stops the mentions of the blocked person, an agent of theirs included, and nobody else's", async ({
    expect,
  }) => {
    await block(ada, brook.id);

    await mention(ada.id, brook.id);
    await mention(ada.id, brook.id, true);
    expect(await told()).toEqual([]);

    // The other way round, and from anybody else.
    await mention(brook.id, ada.id);
    await mention(ada.id, stranger.id);
    expect(await told()).toEqual([brook.id, ada.id]);

    await unblock(ada, brook.id);
    await mention(ada.id, brook.id);
    expect(await told()).toEqual([brook.id, ada.id, ada.id]);
  });

  it("goes with either account", async ({ expect }) => {
    await block(ada, brook.id);
    await rows.users.deleteById(brook.id);
    expect(await rows.blocks.findMany({})).toEqual([]);
  });
});
