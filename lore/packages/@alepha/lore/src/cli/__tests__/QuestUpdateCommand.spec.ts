import { Alepha } from "alepha";
import {
  CliProvider,
  ConsoleOutputProvider,
  MemoryOutputProvider,
} from "alepha/command";
import { BadRequestError } from "alepha/server";
import {
  FileSystemProvider,
  MemoryFileSystemProvider,
  MemoryShellProvider,
  ShellProvider,
} from "alepha/system";
import { describe, it } from "vitest";

import { QuestCommand } from "../commands/QuestCommand.ts";
import { LoreProjectResolver } from "../services/LoreProjectResolver.ts";

/**
 * `lore quest update` sends the epic with the other fields, in one
 * `updateQuestById` (#Q6389): the server judges the epic and the release
 * together, and a refusal writes nothing.
 */
describe("lore quest update", () => {
  const setup = (refusal?: Error, changes?: unknown[]) => {
    const alepha = Alepha.create({
      env: {
        LOG_LEVEL: "error",
        LORE_API_KEY: "k",
        LORE_URL: "https://lore.test",
        LORE_PROJECT: "hello",
        HOME: "/nonexistent",
      },
    })
      .with({ provide: FileSystemProvider, use: MemoryFileSystemProvider })
      .with({ provide: ShellProvider, use: MemoryShellProvider })
      .with({ provide: ConsoleOutputProvider, use: MemoryOutputProvider });

    const printed = alepha.inject(MemoryOutputProvider).lines;
    const sent: unknown[] = [];
    Object.assign(
      alepha.inject(LoreProjectResolver) as unknown as Record<string, unknown>,
      {
        projects: {
          getProjectBySlug: async () => ({ id: 7 }),
          getProjectById: async () => ({ id: 7 }),
        },
      },
    );
    const quests = alepha.inject(QuestCommand);
    // No attachQuest and no detachQuest: a call to either fails the test.
    Object.assign(quests as unknown as Record<string, unknown>, {
      epicApi: { getEpicByNumber: async () => ({ id: 15, number: 2 }) },
      releaseApi: { getReleases: async () => [{ id: 71, tag: "1.0.0" }] },
      questApi: {
        getQuestByShortId: async () => ({ id: 42, shortId: 9, epicId: 14 }),
        updateQuestById: async (request: unknown) => {
          sent.push(request);
          if (refusal) throw refusal;
          return {
            id: 42,
            shortId: 9,
            metadata: { status: "todo", ...(changes ? { changes } : {}) },
          };
        },
      },
    });
    const run = async (argv: string) => {
      await alepha.inject(CliProvider).run(quests.update, { argv });
      return printed.join("\n");
    };
    return { run, sent, printed };
  };

  it("sends the epic, the release and the token in one call", async ({
    expect,
  }) => {
    const { run, sent } = setup();
    const at = "2026-12-01T00:00:00.000Z";
    const out = await run(
      `Q9 --title Moved --epic E2 --release 1.0.0 --expected-updated-at ${at}`,
    );
    expect(sent).toEqual([
      {
        params: { id: 42 },
        body: {
          title: "Moved",
          epicId: 15,
          releaseId: 71,
          expectedUpdatedAt: at,
        },
      },
    ]);
    expect(out).toContain("Updated Q9: title, epic, release; now todo");
  });

  it("prints what changed, as the server answers it", async ({ expect }) => {
    const { run } = setup(undefined, [
      { field: "priority", from: "low", to: "medium" },
      { field: "description", added: 3, removed: 1 },
      { field: "objectives", to: "It stays readable", added: 1 },
      { field: "release", from: "1.0.0" },
    ]);
    const out = await run("Q9 --priority medium");
    expect(out).toContain("  priority: low -> medium");
    expect(out).toContain("  description: +3 -1");
    expect(out).toContain("  objectives: +1 none -> It stays readable");
    expect(out).toContain("  release: 1.0.0 -> none");
  });

  it("takes it out of its epic with 0", async ({ expect }) => {
    const { run, sent } = setup();
    await run("Q9 --epic 0");
    expect(sent).toEqual([{ params: { id: 42 }, body: { epicId: null } }]);
  });

  it("prints nothing done when it is refused", async ({ expect }) => {
    const { run, sent, printed } = setup(new BadRequestError("Cannot attach"));
    await expect(run("Q9 --epic E2 --release 1.0.0")).rejects.toThrow(
      "Cannot attach",
    );
    expect(sent).toHaveLength(1);
    expect(printed.join("\n")).not.toContain("Updated");
  });
});
