import { ProjectExportController, ProjectExportService } from "@lore/core/api";
import { comments, type Project } from "@lore/core/schemas";
import { ExportBundleReader } from "@lore/core/testing";
import { Alepha, AlephaError } from "alepha";
import { OrganizationRankController } from "alepha/api/organizations";
import { AlephaApiUsers, UserService } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import { bootLore } from "./fixtures/bootLore.ts";
import {
  createTestEpic,
  createTestFolio,
  createTestProject,
  createTestQuest,
  TestEntityRepositories,
} from "./fixtures/entities.ts";

class ExportRepositories extends TestEntityRepositories {
  comments = $repository(comments);
}

/**
 * Project exports (#E198, #Q4839): the start, status and download actions,
 * the job that builds the bundle, and its gates.
 */
describe("project export", () => {
  let alepha: Alepha;
  let repos: ExportRepositories;
  let project: Project;
  let owner: string;
  let reader: string;
  const as = (id: string) =>
    ({ user: { id, roles: ["user"], realm: "users" } }) as never;

  const person = async (name: string) =>
    (
      await alepha
        .inject(UserService)
        .createUser({ username: name, email: `${name}@example.com` })
    ).id;

  /**
   * Give `userId` a rank holding exactly `permissions` in the project.
   */
  const rank = async (userId: string, permissions: string[]) => {
    const organizationId = project.organizationId!;
    const ranks = alepha.inject(OrganizationRankController);
    const key = `r${permissions.length}${userId.slice(0, 4)}`;
    await ranks.saveOrganizationRank.fetch(
      {
        params: { organizationId, key },
        body: { name: key, permissions },
      },
      as(owner),
    );
    await repos.members.create({ organizationId, userId });
    await ranks.assignOrganizationRank.fetch(
      { params: { organizationId, userId }, body: { key } },
      as(owner),
    );
  };

  const controller = () => alepha.inject(ProjectExportController);

  /**
   * Start an export as `userId`, build it, and read the bundle back.
   */
  const exportAs = async (
    userId: string,
    body: Record<string, unknown> = {},
  ) => {
    const started = (
      await controller().startProjectExport.fetch(
        { params: { id: project.id }, body },
        as(userId),
      )
    ).data;
    await alepha.inject(ProjectExportService).build(started.id);
    const status = (
      await controller().getProjectExport.fetch(
        { params: { id: project.id, exportId: started.id } },
        as(userId),
      )
    ).data;
    assertReady(status);
    const file = (
      await controller().downloadProjectExport.fetch(
        { params: { id: project.id, exportId: started.id } },
        as(userId),
      )
    ).data as unknown as Blob;
    const bytes = new Uint8Array(
      await file.arrayBuffer(),
    ) as Uint8Array<ArrayBuffer>;
    return { status, started, bytes };
  };

  const assertReady = (status: { status: string; error?: string }) => {
    if (status.status !== "ready") {
      throw new AlephaError(`export ${status.status}: ${status.error ?? ""}`);
    }
  };

  const text = (files: Map<string, Uint8Array>, path: string) =>
    new TextDecoder().decode(files.get(path));

  beforeEach(async () => {
    alepha = Alepha.create({
      env: { LOG_LEVEL: "error", DATABASE_URL: ":memory:" },
    });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    bootLore(alepha);
    repos = alepha.inject(ExportRepositories);
    await alepha.start();

    owner = await person("owner");
    reader = await person("reader");
    project = await createTestProject(alepha, { createdBy: owner });

    const epic = await createTestEpic(alepha, project, {
      number: 7,
      title: "Ship: the cart",
      status: "in_progress",
    });
    const quest = await createTestQuest(alepha, project, {
      shortId: 1,
      title: "Cart: pay",
      epicId: epic.id,
      tags: ["feat"],
      acceptedAt: "2026-12-01T10:00:00.000Z",
      acceptedBy: owner,
      objectives: [{ id: 0, title: "Pay", completed: true }],
    });
    await createTestQuest(alepha, project, {
      shortId: 2,
      title: "Loose one",
      area: "docs",
    });
    await repos.comments.create({
      projectId: project.id,
      subjectType: "quest",
      subjectId: quest.id,
      authorId: owner,
      body: "Looks good.",
    });
    await createTestFolio(alepha, project, {
      shortId: 1,
      title: "Design",
      content: "# Design\n\nThe cart.",
      epicId: epic.id,
    });
    await createTestFolio(alepha, project, {
      shortId: 2,
      title: "Keys",
      protected: true,
      content: "ciphertext",
    });
  });

  afterEach(async () => {
    await alepha.stop();
  });

  it("writes quests, epics and folios, and names a protected folio as left out", async ({
    expect,
  }) => {
    const { status, bytes } = await exportAs(owner);
    const files = await new ExportBundleReader().files(bytes);

    expect([...files.keys()].sort()).toEqual([
      "epics/E7.md",
      "folios/F1.md",
      "manifest.json",
      "quests/Q1.md",
      "quests/Q2.md",
    ]);
    const quest = new ExportBundleReader().frontmatter(
      text(files, "quests/Q1.md"),
    );
    expect(quest.fields).toMatchObject({
      shortId: 1,
      title: "Cart: pay",
      status: "in_progress",
      epic: 7,
      tags: ["feat"],
      createdBy: "owner@example.com",
      acceptedBy: "owner@example.com",
    });
    expect(quest.body).toContain("- [x] Pay");
    expect(quest.body).toContain("### owner@example.com,");
    expect(quest.body).toContain("Looks good.");
    expect(text(files, "epics/E7.md")).toContain("- [[#Q1]] Cart: pay");
    expect(text(files, "epics/E7.md")).toContain("- [[#F1]] Design");
    expect(status.manifest).toMatchObject({
      kinds: ["quests", "epics", "folios"],
      counts: { quests: 2, epics: 1, folios: 1, attachments: 0 },
      leftOut: [
        { kind: "folios", ref: "F2", title: "Keys", reason: "protected" },
      ],
      exportedBy: "owner@example.com",
    });
    expect(status.filename).toMatch(/\.zip$/);
    expect(status.downloadUrl).toBe(
      `/api/projects/${project.id}/exports/${status.id}/download`,
    );
  });

  it("writes each kind in its own format with native: quests and epics as CSV, folios as Markdown, in one zip (#Q4889)", async ({
    expect,
  }) => {
    const { status, bytes } = await exportAs(owner, { format: "native" });
    const files = await new ExportBundleReader().files(bytes);

    expect([...files.keys()].sort()).toEqual([
      "epics.csv",
      "folios/F1.md",
      "manifest.json",
      "quests.csv",
    ]);
    const quests = text(files, "quests.csv").trimEnd().split("\n");
    expect(quests[0]).toContain('"shortId"');
    expect(quests).toHaveLength(3);
    expect(text(files, "quests.csv")).toContain("Cart: pay");
    const epics = text(files, "epics.csv").trimEnd().split("\n");
    expect(epics[0]).toBe(
      '"number","title","status","release","dependsOn","quests","questsCompleted","createdAt","updatedAt","startedAt","completedAt","description"',
    );
    expect(epics[1]).toContain('"7","Ship: the cart","in_progress"');
    // E7 holds Q1, in progress: one quest, none done.
    expect(epics[1]).toContain('"1","0"');
    expect(text(files, "folios/F1.md")).toContain("The cart.");
    expect(status.manifest).toMatchObject({
      format: "native",
      kinds: ["quests", "epics", "folios"],
      counts: { quests: 2, epics: 1, folios: 1 },
    });
    expect(status.filename).toMatch(/\.zip$/);
  });

  it("serves a CSV kind asked alone as its own file with native, and the folios alone as a zip (#Q4889)", async ({
    expect,
  }) => {
    const epics = await exportAs(owner, {
      kinds: ["epics"],
      format: "native",
    });
    expect(epics.status.filename).toMatch(/-epics\.csv$/);
    expect(new TextDecoder().decode(epics.bytes)).toContain("Ship: the cart");

    const quests = await exportAs(owner, {
      kinds: ["quests"],
      format: "native",
    });
    expect(quests.status.filename).toMatch(/-quests\.csv$/);
    expect(new TextDecoder().decode(quests.bytes)).toContain("Loose one");

    const folios = await exportAs(owner, {
      kinds: ["folios"],
      format: "native",
    });
    expect(folios.status.filename).toMatch(/\.zip$/);
    const files = await new ExportBundleReader().files(folios.bytes);
    expect([...files.keys()].sort()).toEqual(["folios/F1.md", "manifest.json"]);
  });

  it("names people by their public name for a reader without member:read", async ({
    expect,
  }) => {
    await rank(reader, [
      "project:read",
      "quest:read",
      "epic:read",
      "folio:read",
    ]);
    const { bytes, status } = await exportAs(reader);
    const files = await new ExportBundleReader().files(bytes);
    const quest = text(files, "quests/Q1.md");

    expect(quest).toContain('createdBy: "owner"');
    expect(quest).not.toContain("@example.com");
    expect(status.manifest?.exportedBy).toBe("reader");
  });

  it("exports only the kinds the reader may read, and refuses one asked for", async ({
    expect,
  }) => {
    await rank(reader, ["project:read", "quest:read", "epic:read"]);

    await expect(
      controller().startProjectExport.fetch(
        { params: { id: project.id }, body: { kinds: ["folios"] } },
        as(reader),
      ),
    ).rejects.toThrow(/folio:read/);

    const { status } = await exportAs(reader);
    expect(status.kinds).toEqual(["quests", "epics"]);
  });

  it("keeps what the filters name: an epic, a status, an area", async ({
    expect,
  }) => {
    const epicOnly = await exportAs(owner, { filters: { epic: 7 } });
    const files = await new ExportBundleReader().files(epicOnly.bytes);
    expect([...files.keys()].sort()).toEqual([
      "epics/E7.md",
      "folios/F1.md",
      "manifest.json",
      "quests/Q1.md",
    ]);

    const todo = await exportAs(owner, {
      kinds: ["quests"],
      filters: { status: ["todo"], area: ["docs"] },
    });
    expect([
      ...(await new ExportBundleReader().files(todo.bytes)).keys(),
    ]).toEqual(["manifest.json", "quests/Q2.md"]);

    await expect(
      controller().startProjectExport.fetch(
        { params: { id: project.id }, body: { filters: { epic: 99 } } },
        as(owner),
      ),
    ).rejects.toThrow(/E99/);
  });

  it("writes the quests alone as CSV, and refuses another kind in CSV", async ({
    expect,
  }) => {
    const { bytes, status } = await exportAs(owner, { format: "csv" });
    const csv = new TextDecoder().decode(bytes);
    expect(status.kinds).toEqual(["quests"]);
    expect(status.filename).toMatch(/\.csv$/);
    expect(csv).toContain("Cart: pay");
    expect(csv).toContain("Loose one");

    await expect(
      controller().startProjectExport.fetch(
        {
          params: { id: project.id },
          body: { kinds: ["folios"], format: "csv" },
        },
        as(owner),
      ),
    ).rejects.toThrow(/only quests export as csv/);
  });

  it("exports an assigned quest nobody started as todo, with its assignee (#E196)", async ({
    expect,
  }) => {
    await createTestQuest(alepha, project, {
      shortId: 3,
      title: "Planned for the owner",
      acceptedBy: owner,
    });

    const { bytes } = await exportAs(owner, { format: "csv" });
    const row = new TextDecoder()
      .decode(bytes)
      .split("\n")
      .find((it) => it.includes("Planned for the owner"));
    // shortId, title, status, ..., createdBy, acceptedBy, completedBy,
    // createdAt, acceptedAt: todo, the assignee named, no start.
    expect(row).toMatch(
      /^"3","Planned for the owner","todo",.*"owner@example\.com","owner@example\.com","","[^"]+","",/,
    );
  });

  it("writes a CSV of several pages under one header", async ({ expect }) => {
    for (let n = 100; n < 195; n++) {
      await createTestQuest(alepha, project, {
        shortId: n,
        title: `Bulk ${n}`,
      });
    }
    const { bytes } = await exportAs(owner, { format: "csv" });
    const lines = new TextDecoder().decode(bytes).trimEnd().split("\n");
    expect(lines.filter((line) => line.startsWith('"shortId",'))).toHaveLength(
      1,
    );
    expect(lines.filter((line) => line.includes("Bulk "))).toHaveLength(95);
  });

  it("refuses a status no quest has, rather than export nothing", async ({
    expect,
  }) => {
    await expect(
      controller().startProjectExport.fetch(
        {
          params: { id: project.id },
          // A status the quest list never shows, as a typo would send it.
          body: { filters: { status: ["done" as never] } },
        },
        as(owner),
      ),
    ).rejects.toThrow();
  });

  it("runs one export per member at a time, and fails one left pending", async ({
    expect,
  }) => {
    // The build never finishes, as a killed run would leave it: the job
    // runs in the background and could otherwise beat the stale check.
    alepha.inject(ProjectExportService).build = async () => {};
    const start = () =>
      controller().startProjectExport.fetch(
        { params: { id: project.id }, body: {} },
        as(owner),
      );
    const first = (await start()).data;
    await expect(start()).rejects.toThrow(/already running/);

    await alepha
      .inject(DateTimeProvider)
      .travel(ProjectExportService.STALE_MINUTES + 1, "minutes");
    const stale = (
      await controller().getProjectExport.fetch(
        { params: { id: project.id, exportId: first.id } },
        as(owner),
      )
    ).data;
    expect(stale.status).toBe("failed");
    expect((await start()).data.status).toBe("pending");
  });

  it("serves one folio alone as its own Markdown file, and a protected one as a zip", async ({
    expect,
  }) => {
    const one = await exportAs(owner, {
      kinds: ["folios"],
      filters: { folios: [1] },
    });
    expect(one.status.filename).toBe("F1.md");
    expect(one.status.manifest?.file).toBe("folios/F1.md");
    const markdown = new ExportBundleReader().frontmatter(
      new TextDecoder().decode(one.bytes),
    );
    expect(markdown.fields).toMatchObject({ shortId: 1, title: "Design" });
    expect(markdown.body).toContain("The cart.");

    const locked = await exportAs(owner, {
      kinds: ["folios"],
      filters: { folios: [2] },
    });
    expect(locked.status.filename).toMatch(/\.zip$/);
    expect(locked.status.manifest).toMatchObject({
      counts: { folios: 0 },
      leftOut: [{ ref: "F2", reason: "protected" }],
    });
    expect(locked.status.manifest?.file).toBeUndefined();
  });

  it("is its requester's alone: another member reads a 404", async ({
    expect,
  }) => {
    await rank(reader, ["project:read", "quest:read", "member:read"]);
    const { started } = await exportAs(owner);

    await expect(
      controller().getProjectExport.fetch(
        { params: { id: project.id, exportId: started.id } },
        as(reader),
      ),
    ).rejects.toThrow(/No such export/);
    await expect(
      controller().downloadProjectExport.fetch(
        { params: { id: project.id, exportId: started.id } },
        as(reader),
      ),
    ).rejects.toThrow(/No such export/);
  });
});
