import { Alepha, AlephaError } from "alepha";
import {
  CliProvider,
  CommandError,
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
 * `lore quest create` sends `epicId` and `assigneeId` inside the single atomic
 * `createQuest` call (#Q5474) instead of issuing separate post-create HTTP
 * calls that could leave an orphaned quest behind.
 */
describe("lore quest create atomic action (#Q5474)", () => {
  const create = (
    overrides: {
      createQuest?: (request: any) => Promise<any>;
      acceptQuest?: (request: any) => Promise<any>;
    } = {},
  ) => {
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
    const sent: Array<[string, unknown]> = [];
    const record =
      (
        name: string,
        answer: (request: any) => unknown = () => ({ ok: true }),
      ) =>
      async (request: unknown) => {
        sent.push([name, request]);
        return await answer(request);
      };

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
    const aliceId = "01900000-0000-7000-8000-000000000001";
    const defaultCreated = {
      id: 42,
      shortId: 9,
      title: "Atomic quest",
      metadata: { status: "todo" },
    };

    Object.assign(quests as unknown as Record<string, unknown>, {
      projectApi: {
        getProjectUsers: record("getProjectUsers", () => [
          { id: aliceId, username: "alice", assignable: true },
        ]),
      },
      epicApi: {
        getEpicByNumber: record("getEpicByNumber", () => ({
          id: 15,
          number: 2,
          status: "ready",
        })),
        attachQuest: record("attachQuest", () => {
          throw new AlephaError("attachQuest should not be called separately");
        }),
      },
      releaseApi: {
        getReleases: record("getReleases", () => [
          { id: 71, tag: "1.0.0" },
          { id: 72, tag: "2.0.0", draftAt: "2026-12-01T00:00:00.000Z" },
        ]),
      },
      questApi: {
        createQuest: record(
          "createQuest",
          overrides.createQuest ?? (() => defaultCreated),
        ),
        assignQuest: record("assignQuest", () => {
          throw new AlephaError("assignQuest should not be called separately");
        }),
        acceptQuest: record(
          "acceptQuest",
          overrides.acceptQuest ??
            (() => ({
              ...defaultCreated,
              metadata: { status: "in_progress" },
            })),
        ),
      },
    });

    const run = async (argv: string) => {
      printed.length = 0;
      sent.length = 0;
      await alepha.inject(CliProvider).run(quests.create, { argv });
      return {
        out: printed.join("\n"),
        sent: [...sent],
      };
    };

    return { run, aliceId, printed, sent };
  };

  it("passes epicId and assigneeId in the single createQuest request", async ({
    expect,
  }) => {
    const { run, aliceId } = create();

    const result = await run(
      '--title "Atomic quest" --area core --priority high --epic E2 --assignee alice',
    );

    expect(result.sent.map(([name]) => name)).toEqual([
      "getProjectUsers",
      "getEpicByNumber",
      "createQuest",
    ]);
    const createCall = result.sent.find(
      ([name]) => name === "createQuest",
    )![1] as {
      body: Record<string, unknown>;
    };
    expect(createCall.body.epicId).toBe(15);
    expect(createCall.body.assigneeId).toBe(aliceId);
    expect(result.out).toContain(
      "Created Q9 Atomic quest, filed into E2, assigned to alice",
    );
  });

  it("reports failure without printing a partial write when atomic createQuest rolls back", async ({
    expect,
  }) => {
    const { run, printed } = create({
      createQuest: async () => {
        throw new BadRequestError("Cannot assign quest");
      },
    });

    await expect(
      run(
        '--title "Atomic quest" --area core --priority high --epic E2 --assignee alice',
      ),
    ).rejects.toThrow("Cannot assign quest");
    expect(printed.join("\n")).not.toContain("Created Q");
  });

  it("still prints the created quest and exits 1 when --accept is refused after atomic create", async ({
    expect,
  }) => {
    const { run, printed } = create({
      acceptQuest: async () => {
        throw new BadRequestError("Blocked by predecessor");
      },
    });

    await expect(
      run(
        '--title "Atomic quest" --area core --priority high --epic E2 --accept',
      ),
    ).rejects.toThrow(CommandError);
    expect(printed.join("\n")).toContain(
      "Created Q9 Atomic quest, filed into E2",
    );
  });

  it("refuses --accept in a draft release before creating anything, and says the quest is a draft without it (#Q6382)", async ({
    expect,
  }) => {
    const { run, sent } = create();
    const flags = '--title "Later" --area core --priority high';

    await expect(run(`${flags} --release 2.0.0 --accept`)).rejects.toThrow(
      "release 2.0.0 is a draft",
    );
    expect(sent.map(([name]) => name)).toEqual(["getReleases"]);

    const made = await run(`${flags} --release 2.0.0`);
    expect(made.out).toContain("as a draft");
    expect((await run(`${flags} --release 1.0.0`)).out).not.toContain("draft");
  });
});
