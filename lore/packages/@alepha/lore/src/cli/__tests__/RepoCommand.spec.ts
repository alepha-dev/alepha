import { Alepha } from "alepha";
import {
  CliProvider,
  ConsoleInputProvider,
  ConsoleOutputProvider,
  MemoryInputProvider,
  MemoryOutputProvider,
} from "alepha/command";
import {
  FileSystemProvider,
  MemoryFileSystemProvider,
  MemoryShellProvider,
  ShellProvider,
} from "alepha/system";
import { describe, it } from "vitest";

import { RepoCommand } from "../commands/RepoCommand.ts";
import { LoreProjectResolver } from "../services/LoreProjectResolver.ts";

/**
 * `lore repo` (#Q4972): the project's repository on any forge, through a
 * code account it holds, calling the same actions as the `repo_*` tools.
 */
describe("lore repo", () => {
  const connection = {
    id: "0b3c0b3c-0000-4000-8000-000000000002",
    projectId: 7,
    repositoryId: 55,
    codeProvider: "gitlab",
    baseUrl: "https://git.example.com",
    fullPath: "platform/dept/app",
    owner: "platform/dept",
    name: "app",
    fullName: "platform/dept/app",
    url: "https://git.example.com/platform/dept/app",
    defaultBranch: "main",
    connected: true,
    connectedAt: "2026-12-15T10:00:00Z",
  };

  const create = (
    connect: unknown = {
      connection,
      webhook: {
        url: "https://lore.test/api/code/webhooks/gitlab/h1",
        installed: false,
        secret: "f".repeat(64),
      },
    },
  ) => {
    const alepha = Alepha.create({
      env: {
        LORE_API_KEY: "k",
        LORE_URL: "https://lore.test",
        HOME: "/nonexistent",
      },
    })
      .with({ provide: FileSystemProvider, use: MemoryFileSystemProvider })
      .with({ provide: ShellProvider, use: MemoryShellProvider })
      .with({ provide: ConsoleOutputProvider, use: MemoryOutputProvider })
      .with({ provide: ConsoleInputProvider, use: MemoryInputProvider });
    const printed = alepha.inject(MemoryOutputProvider).lines;
    const calls: Array<{ name: string; request: unknown }> = [];
    const command = alepha.inject(RepoCommand);
    Object.assign(
      alepha.inject(LoreProjectResolver) as unknown as Record<string, unknown>,
      {
        projects: {
          getProjectBySlug: async () => ({ id: 7 }),
        },
      },
    );
    const record =
      (name: string, answer: unknown) => async (request: unknown) => {
        calls.push({ name, request });
        return answer;
      };
    Object.assign(command as unknown as Record<string, unknown>, {
      api: {
        getCodeRepository: record("status", { available: false, connection }),
        listCodeRepositories: record("repositories", [
          {
            id: 55,
            fullPath: "platform/dept/app",
            owner: "platform/dept",
            name: "app",
            defaultBranch: "main",
            private: true,
            push: true,
            webUrl: connection.url,
          },
        ]),
        connectCodeRepository: record("connect", connect),
        disconnectCodeRepository: record("disconnect", { available: false }),
      },
    });
    const run = async (cmd: keyof RepoCommand, argv: string) => {
      await alepha.inject(CliProvider).run(command[cmd] as never, { argv });
    };
    return { run, printed, calls };
  };

  it("reads the connected repository, its forge and address", async ({
    expect,
  }) => {
    const { run, printed, calls } = create();
    await run("status", "--project hello");
    expect(calls).toEqual([
      { name: "status", request: { params: { projectId: 7 } } },
    ]);
    expect(printed.join("\n")).toContain(
      "Repository: platform/dept/app on GitLab (https://git.example.com/platform/dept/app)",
    );
  });

  it("lists an account's repositories", async ({ expect }) => {
    const { run, printed, calls } = create();
    await run(
      "repositories",
      "--account acme-gitlab --search dept --project hello",
    );
    expect(calls).toEqual([
      {
        name: "repositories",
        request: {
          params: { projectId: 7 },
          query: { account: "acme-gitlab", search: "dept" },
        },
      },
    ]);
    expect(printed.join("\n")).toContain("platform/dept/app  (id 55, main)");
  });

  it("connects by full path, and shows a webhook it could not write once", async ({
    expect,
  }) => {
    const { run, printed, calls } = create();
    await run(
      "connect",
      "--account acme-gitlab --repo platform/dept/app --project hello",
    );
    expect(calls).toEqual([
      {
        name: "connect",
        request: {
          params: { projectId: 7 },
          body: { account: "acme-gitlab", fullPath: "platform/dept/app" },
        },
      },
    ]);
    const out = printed.join("\n");
    expect(out).toContain("Connected platform/dept/app");
    expect(out).toContain("URL: https://lore.test/api/code/webhooks/gitlab/h1");
    expect(out).toContain(`Secret token: ${"f".repeat(64)}`);
  });

  it("connects by numeric id, and prints no webhook for GitHub", async ({
    expect,
  }) => {
    const { run, printed, calls } = create({
      connection: { ...connection, codeProvider: "github" },
    });
    await run("connect", "--account github-acme --repo 101 --project hello");
    expect(calls[0]?.request).toEqual({
      params: { projectId: 7 },
      body: { account: "github-acme", repositoryId: 101 },
    });
    expect(printed.join("\n")).not.toContain("Secret token");
  });

  it("disconnects", async ({ expect }) => {
    const { run, printed, calls } = create();
    await run("disconnect", "--project hello");
    expect(calls).toEqual([
      { name: "disconnect", request: { params: { projectId: 7 } } },
    ]);
    expect(printed.join("\n")).toContain("Disconnected");
  });
});
