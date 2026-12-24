import { Alepha } from "alepha";
import { FileService } from "alepha/api/files";
import {
  notificationInboxEntity,
  NotificationInboxRecipientProvider,
} from "alepha/api/notifications";
import { AlephaApiUsers, users } from "alepha/api/users";
import { AlephaEmail, MemoryEmailProvider } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer, HttpError } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  AdminReportController,
  CommentService,
  ContentFilter,
  LoreCoreApi,
  ReportController,
} from "../src/api/index.ts";
import { LoreInboxRecipientProvider } from "../src/api/providers/LoreInboxRecipientProvider.ts";
import {
  type Comment,
  comments,
  contentReports,
} from "../src/schemas/index.ts";
import { CoreTestEntities, createTestProject } from "../src/testing/index.ts";

class Rows {
  users = $repository(users);
  comments = $repository(comments);
  reports = $repository(contentReports);
  inbox = $repository(notificationInboxEntity);
}

interface Person {
  id: string;
  roles: string[];
  email: string;
}

/**
 * Reporting a comment (#Q6165), on a subject a package registers: who may
 * read its thread decides who may report it. And who is told, whatever was
 * reported.
 */
describe("reporting a comment", () => {
  let alepha: Alepha;
  let rows: Rows;
  let service: CommentService;
  let reports: ReportController;
  let admin: AdminReportController;
  let projectId: number;
  let author: Person;
  let reader: Person;
  let outsider: Person;
  let boss: Person;
  /**
   * Who reads the threads of the test subject.
   */
  let readers: Set<string>;

  const person = async (name: string, roles = ["user"]): Promise<Person> => {
    const row = await rows.users.create({
      username: name,
      email: `${name}@example.com`,
      roles,
    });
    return { id: row.id, roles, email: row.email! };
  };

  beforeEach(async () => {
    alepha = Alepha.create({
      env: { LOG_LEVEL: "error", DATABASE_URL: ":memory:" },
    });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with({
      provide: NotificationInboxRecipientProvider,
      use: LoreInboxRecipientProvider,
    });
    alepha.with(AlephaApiUsers);
    alepha.with(LoreCoreApi);
    alepha.inject(CoreTestEntities);
    rows = alepha.inject(Rows);
    service = alepha.inject(CommentService);
    readers = new Set();
    service.registerSubject({
      type: "thing",
      load: async () => ({}),
      readable: async (_projectId, _subjectId, user) => readers.has(user.id),
    });
    // A package that says nothing of who reads its threads.
    service.registerSubject({ type: "mute", load: async () => ({}) });
    reports = alepha.inject(ReportController);
    admin = alepha.inject(AdminReportController);
    await alepha.start();
    projectId = (await createTestProject(alepha)).id;
    // Names no random id can hold: "ada" is three hex digits (#Q6306).
    author = await person("zoe");
    reader = await person("brook");
    outsider = await person("casey");
    boss = await person("dana", ["user", "admin"]);
    readers.add(author.id);
    readers.add(reader.id);
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const comment = async (
    body: string,
    extra: { type?: string; attachments?: string[] } = {},
  ): Promise<Comment> =>
    await service.add({
      type: extra.type ?? "thing",
      projectId,
      subjectId: 1,
      authorId: author.id,
      body,
      ...(extra.attachments ? { attachments: extra.attachments } : {}),
    });

  const report = (id: number | string, user: Person) =>
    reports.reportContent.fetch(
      { body: { kind: "comment", id: String(id), reason: "hate" } },
      { user },
    );

  const status = async (call: Promise<unknown>): Promise<number> => {
    try {
      await call;
      return 200;
    } catch (error) {
      if (error instanceof HttpError) return error.status;
      throw error;
    }
  };

  const eventually = async (check: () => Promise<boolean>) => {
    for (let i = 0; i < 80; i++) {
      if (await check()) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  };

  it("records the comment and its author, and removing it removes its files", async ({
    expect,
  }) => {
    const files = alepha.inject(FileService);
    const file = await files.uploadFile(
      new File(["shot"], "shot.png", { type: "image/png" }),
      { user: author },
    );
    const written = await comment("Vile words", { attachments: [file.id] });
    await report(written.id, reader);

    const { data } = await admin.findReports.fetch(
      { query: {} },
      { user: boss },
    );
    const [row] = data.content;
    expect(row).toMatchObject({
      kind: "comment",
      place: "Comment (thing)",
      reported: { id: author.id },
      reporter: { id: reader.id },
      content: "Vile words",
      files: [{ id: file.id, name: "shot.png" }],
    });
    const download = await admin.getReportFile.fetch(
      { params: { id: row!.id, fileId: file.id } },
      { user: boss },
    );
    expect(await download.data.text()).toBe("shot");
    // Only a file the report lists.
    const other = await files.uploadFile(
      new File(["mine"], "other.txt", { type: "text/plain" }),
      { user: author },
    );
    expect(
      await status(
        admin.getReportFile.fetch(
          { params: { id: row!.id, fileId: other.id } },
          { user: boss },
        ),
      ),
    ).toBe(404);

    await admin.removeReportedContent.fetch(
      { params: { id: row!.id } },
      { user: boss },
    );
    expect(await rows.comments.findById(written.id)).toBeUndefined();
    expect(await files.fileRepository.findById(file.id)).toBeUndefined();
    expect((await rows.reports.getById(row!.id)).status).toBe("removed");
  });

  it("closes the report when the comment is gone already", async ({
    expect,
  }) => {
    const written = await comment("Gone soon");
    await report(written.id, reader);
    await service.remove(written.id);
    const [row] = await rows.reports.findMany({});
    const { data } = await admin.removeReportedContent.fetch(
      { params: { id: row!.id } },
      { user: boss },
    );
    expect(data.status).toBe("removed");
  });

  it("answers a report once, when two admins answer it together", async ({
    expect,
  }) => {
    const row = await comment("Twice.");
    await report(row.id, reader);
    const [open] = await rows.reports.findMany({});
    const dismiss = () =>
      status(
        admin.dismissReport.fetch({ params: { id: open!.id } }, { user: boss }),
      );
    expect(
      (await Promise.all([dismiss(), dismiss()])).toSorted((a, b) => a - b),
    ).toEqual([200, 409]);
  });

  it("answers 404 to whoever does not read the thread", async ({ expect }) => {
    const written = await comment("Hidden");
    expect(await status(report(written.id, outsider))).toBe(404);
    expect(await status(report(999_999, reader))).toBe(404);
    expect(await status(report("1; drop", reader))).toBe(404);
    const mute = await comment("Also hidden", { type: "mute" });
    expect(await status(report(mute.id, reader))).toBe(404);
    expect(await rows.reports.count()).toBe(0);
  });

  it("lets nobody report their own comment, or what Lore wrote", async ({
    expect,
  }) => {
    const written = await comment("Mine");
    expect(await status(report(written.id, author))).toBe(400);
    const system = await service.add({
      type: "thing",
      projectId,
      subjectId: 1,
      body: "Deployed",
      source: { kind: "system" },
    });
    expect(await status(report(system.id, reader))).toBe(404);
  });

  it("tells every admin, by the bell and by email, without quoting anything", async ({
    expect,
  }) => {
    const written = await comment("Unspeakable words");
    await report(written.id, reader);

    const email = alepha.inject(MemoryEmailProvider);
    const mails = () =>
      email.records.filter((mail) => mail.subject.startsWith("Content rep"));
    await eventually(
      async () => (await rows.inbox.count()) > 0 && mails().length > 0,
    );
    const inbox = await rows.inbox.findMany({});
    expect(inbox).toHaveLength(1);
    expect(inbox[0]).toMatchObject({
      userId: boss.id,
      href: "/admin/reports",
    });
    expect(mails().map((mail) => mail.to)).toEqual([boss.email]);
    const said = JSON.stringify([inbox, mails()]);
    expect(said).not.toContain("Unspeakable");
    expect(said).not.toContain("zoe");
    expect(said).not.toContain("brook");
  });

  it("keeps the report when an account goes", async ({ expect }) => {
    const written = await comment("Kept");
    await report(written.id, reader);
    await rows.users.deleteById(reader.id);
    const [row] = await rows.reports.findMany({});
    expect(row?.reporterId ?? undefined).toBeUndefined();
    expect(row?.content).toBe("Kept");
  });

  it("refuses a comment holding a blocked word, new or edited, and not Lore's own", async ({
    expect,
  }) => {
    await alepha
      .inject(ContentFilter)
      .moderation.set({ blockedWords: ["vermin"] });
    expect(await status(comment("Such vermin"))).toBe(400);
    const written = await comment("Such people");
    expect(
      await status(service.edit(written.id, { body: "Such vermin" })),
    ).toBe(400);
    const system = await service.add({
      type: "thing",
      projectId,
      subjectId: 1,
      body: "Fixed the vermin module",
      source: { kind: "system" },
    });
    expect(system.id).toBeTruthy();
  });
});
