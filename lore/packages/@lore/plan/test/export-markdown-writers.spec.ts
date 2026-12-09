import { ExportBundleReader } from "@lore/core/testing";
import { Alepha } from "alepha";
import { describe, it } from "vitest";

import {
  EpicMarkdownWriter,
  type QuestExportInput,
  QuestMarkdownWriter,
} from "../src/api/index.ts";

const quest: QuestExportInput = {
  shortId: 123,
  title: '# Fix: the login page, "again"',
  status: "in_progress",
  priority: "high",
  size: 3,
  area: "lore/plan",
  tags: ["bug", "a: b"],
  epic: 12,
  release: "0.38.0",
  createdBy: "ada",
  acceptedBy: "grace@example.com",
  createdAt: "2026-12-01T10:00:00.000Z",
  acceptedAt: "2026-12-02T10:00:00.000Z",
  description: "The page loops.\n\n## Steps\n\n1. open it",
  objectives: [
    { title: "Reproduce", completed: true },
    { title: "Fix\nit", completed: false, waivedReason: "done upstream" },
  ],
  comments: [
    { author: "ada", createdAt: "2026-12-03T10:00:00.000Z", body: "Seen." },
  ],
};

describe("export markdown writers", () => {
  it("writes a quest whose frontmatter reads back to the same fields", ({
    expect,
  }) => {
    const alepha = Alepha.create();
    const text = alepha.inject(QuestMarkdownWriter).write(quest);
    const { fields, body } = new ExportBundleReader().frontmatter(text);

    expect(fields).toEqual({
      shortId: 123,
      title: quest.title,
      status: "in_progress",
      priority: "high",
      size: 3,
      area: "lore/plan",
      tags: ["bug", "a: b"],
      epic: 12,
      release: "0.38.0",
      createdBy: "ada",
      acceptedBy: "grace@example.com",
      createdAt: "2026-12-01T10:00:00.000Z",
      acceptedAt: "2026-12-02T10:00:00.000Z",
    });
    expect(body).toContain(`# Q123 ${quest.title}`);
    expect(body).toContain(quest.description);
    expect(body).toContain("- [x] Reproduce");
    expect(body).toContain("- [ ] Fix it (waived: done upstream)");
    expect(body).toContain("### ada, 2026-12-03T10:00:00.000Z\n\nSeen.");
  });

  it("leaves out a field the quest does not have", ({ expect }) => {
    const text = Alepha.create()
      .inject(QuestMarkdownWriter)
      .write({ ...quest, epic: undefined, objectives: [], comments: [] });
    const { fields, body } = new ExportBundleReader().frontmatter(text);

    expect("epic" in fields).toBe(false);
    expect(body).not.toContain("## Objectives");
    expect(body).not.toContain("## Comments");
  });

  it("writes an epic with its quests and folios as references", ({
    expect,
  }) => {
    const writer = Alepha.create().inject(EpicMarkdownWriter);
    const text = writer.write({
      number: 12,
      title: "Export: a bundle",
      status: "in_progress",
      dependsOn: 11,
      createdAt: "2026-12-01T10:00:00.000Z",
      description: "Goal.",
      quests: [{ shortId: 123, title: "Writer", status: "todo" }],
      folios: [{ shortId: 52, title: "Decisions" }],
    });
    const { fields, body } = new ExportBundleReader().frontmatter(text);

    expect(writer.path(12)).toBe("epics/E12.md");
    expect(fields).toEqual({
      number: 12,
      title: "Export: a bundle",
      status: "in_progress",
      dependsOn: 11,
      createdAt: "2026-12-01T10:00:00.000Z",
    });
    expect(body).toContain("- [[#Q123]] Writer (todo)");
    expect(body).toContain("- [[#F52]] Decisions");
  });
});
