import { ProjectController } from "@lore/core/api";
import { ReadCounter } from "@lore/core/testing";
import { Alepha } from "alepha";
import { FileService } from "alepha/api/files";
import { AlephaApiUsers, UserService } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { AlephaMcp } from "alepha/mcp";
import { AlephaOrm } from "alepha/orm";
import { AlephaSecurity, currentUserAtom } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { AlephaFake } from "alepha/testing/faker";
import { describe, expect, it } from "vitest";

import {
  LorePlanApi,
  QuestAttachmentController,
  QuestController,
} from "../src/api/index.ts";
import { QuestTools } from "../src/mcp/index.ts";
import { LorePlanMcp } from "../src/mcp/index.ts";

/**
 * The incident this closes: the owner attached a screenshot to a quest and the
 * agent working it could not see the file, or even know it was there.
 *
 * Same identity-injection shim as `quest-tools-comments.spec.ts`.
 */

// 1x1 transparent PNG.
const PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

// The file this surface was reopened for: an agent writes the mockup, the
// next agent reads it, the owner downloads it and opens it locally.
const MOCKUP_HTML =
  "<!doctype html><title>Mockup</title><main><h1>Quest board</h1></main>";

const setup = async () => {
  const alepha = Alepha.create({
    env: {
      LOG_LEVEL: "error",
      SERVER_PORT: 0,
      DATABASE_URL: ":memory:",
      PUBLIC_URL: "https://lore.example.test/",
    },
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
  alepha.with(ReadCounter);

  const counter = alepha.inject(ReadCounter);
  const questTools = alepha.inject(QuestTools);
  const questApi = alepha.inject(QuestController);
  const attachmentApi = alepha.inject(QuestAttachmentController);
  const projectApi = alepha.inject(ProjectController);
  const users = alepha.inject(UserService);
  await alepha.start();

  const owner = await users.createUser({ username: "owner" });
  const OWNER = owner.id;

  const asUser = <R>(userId: string, fn: () => R): R =>
    alepha.context.run(() => {
      alepha.store.set(currentUserAtom, { id: userId, roles: ["user"] });
      return fn();
    });

  // mirrors quest-tools-comments.spec.ts's own tool-execute helper
  const call = (tool: any, params: Record<string, unknown>, userId = OWNER) =>
    asUser(userId, () => tool.execute(params));

  const project = await asUser(OWNER, () =>
    projectApi.createProject({ body: { title: "Test" } }),
  );

  const quest = await call(questTools.quest_create, {
    project: project.id,
    title: "Wire the pipeline",
    description: "x",
    area: "core",
    priority: "medium",
  });

  /**
   * Upload a file and hang it off the quest, the way the UI does: one call to
   * put the bytes in storage, a second to record the id on the quest.
   */
  const attach = async (
    name: string,
    type: string,
    bytes: Buffer,
    questId = quest.id,
  ): Promise<string> => {
    const uploaded = await asUser(OWNER, () =>
      attachmentApi.uploadAttachment({
        // Re-wrapped so the part is an `ArrayBuffer`-backed view: a bare
        // `Buffer` is `ArrayBufferLike` and does not satisfy `BlobPart`.
        body: { file: new File([new Uint8Array(bytes)], name, { type }) },
      }),
    );
    await asUser(OWNER, () =>
      attachmentApi.addAttachment({
        params: { id: questId },
        body: { fileId: uploaded.fileId },
      }),
    );
    return uploaded.fileId;
  };

  return {
    alepha,
    counter,
    questTools,
    questApi,
    attachmentApi,
    project,
    quest,
    call,
    asUser,
    attach,
    OWNER,
  };
};

describe("Lore MCP: quest attachments", () => {
  it("quest_get lists nothing, and quest_list counts zero, on a bare quest", async () => {
    const { questTools, project, quest, call } = await setup();

    const res = await call(questTools.quest_get, { id: quest.id });
    expect(res.attachments).toEqual([]);

    const list = await call(questTools.quest_list, { project: project.id });
    expect(list.quests[0].attachmentCount).toBe(0);
  });

  it("quest_get lists an attachment and quest_attachment_get returns it as an image block", async () => {
    const { questTools, project, quest, call, attach } = await setup();

    const fileId = await attach("screenshot.png", "image/png", PNG_BYTES);

    const res = await call(questTools.quest_get, { id: quest.id });
    expect(res.attachments).toHaveLength(1);
    expect(res.attachments[0]).toMatchObject({
      id: fileId,
      name: "screenshot.png",
      mimeType: "image/png",
    });
    expect(res.attachments[0].size).toBeGreaterThan(0);

    const list = await call(questTools.quest_list, { project: project.id });
    expect(list.quests[0].attachmentCount).toBe(1);

    // The point of the whole quest: bytes an agent can actually look at.
    const opened = await call(questTools.quest_attachment_get, {
      id: quest.id,
      attachmentId: fileId,
    });
    expect(opened.content).toHaveLength(1);
    expect(opened.content[0].type).toBe("image");
    expect(opened.content[0].mimeType).toBe("image/png");
    expect(Buffer.from(opened.content[0].data, "base64")).toEqual(PNG_BYTES);
  });

  it("decodes a text-like attachment inline", async () => {
    const { questTools, quest, call, attach } = await setup();

    const fileId = await attach(
      "probe.txt",
      "text/plain",
      Buffer.from("p75 = 118ms", "utf8"),
    );

    const opened = await call(questTools.quest_attachment_get, {
      id: quest.id,
      attachmentId: fileId,
    });
    expect(opened.content[0].type).toBe("text");
    expect(opened.content[0].text).toContain("p75 = 118ms");
  });

  it("reads a png back through quest_attachment_get", async () => {
    const { questTools, quest, call, attach } = await setup();

    const fileId = await attach("p75-after.png", "image/png", PNG_BYTES);

    const opened = await call(questTools.quest_attachment_get, {
      id: quest.id,
      attachmentId: fileId,
    });
    expect(opened.content[0].type).toBe("image");
    expect(Buffer.from(opened.content[0].data, "base64")).toEqual(PNG_BYTES);

    // And it is listed, so the agent that wrote it can point at it.
    const res = await call(questTools.quest_get, { id: quest.id });
    expect(res.attachments.map((a: any) => a.id)).toEqual([fileId]);
  });

  it("reads an HTML mockup back decoded", async () => {
    const { questTools, quest, call, attach } = await setup();

    const fileId = await attach(
      "Mockup.html",
      "text/html",
      Buffer.from(MOCKUP_HTML, "utf8"),
    );

    const opened = await call(questTools.quest_attachment_get, {
      id: quest.id,
      attachmentId: fileId,
    });
    expect(opened.content[0].type).toBe("text");
    expect(opened.content[0].text).toContain("<h1>Quest board</h1>");
  });

  it("takes a type it cannot render inline, and says so on read", async () => {
    const { questTools, quest, call, attach } = await setup();

    // This used to be "refuses a type it could not read back": the tool held
    // an eight-type allowlist so that everything an agent could attach, an
    // agent could also read. It cost the quest the files it is worked from
    // to buy a property nobody needed, since an agent attaching a zip knows
    // it attached a zip and the human on the other end is who opens it.
    const fileId = await attach("bundle.zip", "application/zip", PNG_BYTES);

    const opened = await call(questTools.quest_attachment_get, {
      id: quest.id,
      attachmentId: fileId,
    });
    expect(opened.content[0].text).toContain("not inline-viewable");
  });

  /*
    ⚠️ `quest_attachment_add` moves NO bytes since 2026-09-06. Base64 through
    a JSON-RPC frame capped every attachment at 2 MB while the bucket behind
    it accepts ten, so the bytes went to `lore attachments push` and the tool
    kept its name, its description and a target check. The cases it used to
    carry - a media type that is not one, a payload that is not base64 - went
    with `AttachmentUploadService`; the CLI checks the first and the second
    cannot exist any more.
  */
  describe("quest_attachment_add", () => {
    it("uploads nothing and answers with the command that does", async () => {
      const { questTools, project, quest, call } = await setup();

      const answer = await call(questTools.quest_attachment_add, {
        id: quest.id,
        file: "./p75-after.png",
      });

      expect(answer.command).toBe(
        `lore attachments push ./p75-after.png --project ${project.id} --quest ${quest.shortId}`,
      );
      expect(answer.projectId).toBe(project.id);
      expect(answer.shortId).toBe(quest.shortId);

      // Nothing was attached: the quest is exactly as it was.
      const after = await call(questTools.quest_get, { id: quest.id });
      expect(after.attachments).toEqual([]);
    });

    /**
     * ⚠️ The global `id` is what an agent holding a reference passes, and the
     * CLI does not take one. The answer has to carry the shortId or the line
     * it prints is not runnable.
     */
    it("turns a global id into the shortId the command addresses", async () => {
      const { questTools, alepha, asUser, call, OWNER } = await setup();

      // A SECOND project, so its first quest's per-project shortId restarts at
      // 1 while the global id keeps counting. In one project the two are equal
      // and this assertion would pass on a tool answering with either.
      const other = await asUser(OWNER, () =>
        alepha
          .inject(ProjectController)
          .createProject({ body: { title: "Second" } }),
      );
      const quest = await call(questTools.quest_create, {
        project: other.id,
        title: "Elsewhere",
        description: "x",
        area: "core",
        priority: "medium",
      });
      expect(quest.id).not.toBe(quest.shortId);

      const answer = await call(questTools.quest_attachment_add, {
        id: quest.id,
        file: "./chart.png",
      });

      expect(answer.shortId).toBe(quest.shortId);
      expect(answer.projectId).toBe(other.id);
      expect(answer.command).toContain(`--quest ${quest.shortId}`);
    });

    it("quotes a path a shell would otherwise split", async () => {
      const { questTools, quest, call } = await setup();

      const answer = await call(questTools.quest_attachment_add, {
        id: quest.id,
        file: "./my notes.csv",
        name: "notes for #Q1.csv",
      });

      expect(answer.command).toContain("'./my notes.csv'");
      expect(answer.command).toContain("--name 'notes for #Q1.csv'");
    });

    /**
     * The gap the returned message exists to close: the MCP session is
     * authenticated as the user and a shell is not, so an agent with no
     * credential would read the CLI's refusal as a broken CLI.
     */
    it("names both ways to authenticate the shell it sends you to", async () => {
      const { questTools, quest, call } = await setup();

      const answer = await call(questTools.quest_attachment_add, {
        id: quest.id,
        file: "./chart.png",
      });

      expect(answer.authentication).toContain("lore login");
      expect(answer.authentication).toContain("LORE_API_KEY");
      // This instance, by its PUBLIC_URL: the CLI has no default one, and
      // the `--project` id only means something here (#Q4784).
      expect(answer.authentication).toContain(
        "LORE_URL=https://lore.example.test lore login",
      );
    });

    it("refuses a quest that is not in the project", async () => {
      const { questTools, project, call } = await setup();

      await expect(
        call(questTools.quest_attachment_add, {
          shortId: 9999,
          project: project.id,
          file: "./chart.png",
        }),
      ).rejects.toThrow();
    });

    it("answers for a completed quest", async () => {
      const { questTools, project, call } = await setup();

      const closed = await call(questTools.quest_create, {
        project: project.id,
        title: "Already shipped",
        description: "x",
        area: "core",
        priority: "medium",
        accept: true,
      });
      await call(questTools.quest_complete, { id: closed.id, message: "done" });

      // Evidence arrives at the end, which is the whole reason attaching to a
      // completed quest is allowed where every other write on one is not.
      const answer = await call(questTools.quest_attachment_add, {
        id: closed.id,
        file: "./proof.png",
      });
      expect(answer.command).toContain(`--quest ${closed.shortId}`);
    });
  });

  it("refuses a file id that is not on this quest", async () => {
    const { questTools, project, quest, call, attach } = await setup();

    // A second quest in the same project, carrying the file. Reading it
    // through the FIRST quest must 404, or the tool is a way to
    // enumerate files by id through any quest the caller can see.
    const other = await call(questTools.quest_create, {
      project: project.id,
      title: "Elsewhere",
      description: "x",
      area: "core",
      priority: "medium",
    });
    const fileId = await attach(
      "elsewhere.png",
      "image/png",
      PNG_BYTES,
      other.id,
    );

    await expect(
      call(questTools.quest_attachment_get, {
        id: quest.id,
        attachmentId: fileId,
      }),
    ).rejects.toThrow(/not found on this quest/i);
  });
});

/**
 * The HTTP list behind `QuestAttachments.tsx`, which used to resolve one
 * file per `getFileById` — a D1 round trip each.
 *
 * Two properties of that loop had to survive the batching, and neither is
 * visible in the value it returns on the happy path: the ORDER is the
 * owner's attach order, and a row that outlived its blob is skipped rather
 * than taking the list down with it.
 */
describe("listQuestAttachments", () => {
  it("lists every attachment in attach order, in one read", async () => {
    const { attachmentApi, quest, asUser, attach, counter, OWNER } =
      await setup();

    await attach("first.png", "image/png", PNG_BYTES);
    await attach("second.txt", "text/plain", Buffer.from("hello", "utf8"));
    await attach("third.png", "image/png", PNG_BYTES);

    counter.reset();
    const listed = await asUser(OWNER, () =>
      attachmentApi.listQuestAttachments({ params: { id: quest.id } }),
    );

    expect(listed.map((it) => it.name)).toEqual([
      "first.png",
      "second.txt",
      "third.png",
    ]);
    expect(listed[1]).toMatchObject({ mimeType: "text/plain", size: 5 });

    // Three attachments, ONE read of `files`. It was one per attachment.
    expect(counter.of("files")).toBe(1);
  });

  it("skips an attachment whose file row is gone, and keeps the rest", async () => {
    const { alepha, attachmentApi, quest, asUser, attach, OWNER } =
      await setup();

    await attach("kept.png", "image/png", PNG_BYTES);
    const doomed = await attach("gone.png", "image/png", PNG_BYTES);
    await attach("also-kept.txt", "text/plain", Buffer.from("x", "utf8"));

    // A row can outlive its blob, and vice versa — a purge job or a manual
    // delete. The id stays on the quest either way.
    await alepha.inject(FileService).fileRepository.deleteById(doomed);

    const listed = await asUser(OWNER, () =>
      attachmentApi.listQuestAttachments({ params: { id: quest.id } }),
    );

    // Absent from the batched result set has to mean exactly what the old
    // per-file `catch` meant: drop that one, keep the order of the others.
    expect(listed.map((it) => it.name)).toEqual(["kept.png", "also-kept.txt"]);
  });

  it("answers an empty list without reading anything", async () => {
    const { attachmentApi, quest, asUser, counter, OWNER } = await setup();

    counter.reset();
    const listed = await asUser(OWNER, () =>
      attachmentApi.listQuestAttachments({ params: { id: quest.id } }),
    );

    // `inArray: []` throws, so a quest with no attachments must return
    // before the query rather than passing it an empty list.
    expect(listed).toEqual([]);
    expect(counter.of("files")).toBe(0);
  });
});
