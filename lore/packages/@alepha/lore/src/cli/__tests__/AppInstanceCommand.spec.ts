import { Alepha } from "alepha";
import {
  CliProvider,
  ConsoleOutputProvider,
  MemoryOutputProvider,
} from "alepha/command";
import {
  FileSystemProvider,
  MemoryFileSystemProvider,
  MemoryShellProvider,
  ShellProvider,
} from "alepha/system";
import { describe, it } from "vitest";

import { AppInstanceCommand } from "../commands/AppInstanceCommand.ts";
import { LoreProjectResolver } from "../services/LoreProjectResolver.ts";

/**
 * `lore apps instance create | update --machine <slug>` (#Q3140): the machine
 * is named by slug among those lent to the project, in the same command that
 * creates the copy, and its id works too, for a script holding one.
 */
describe("lore apps instance --machine and --follow-tag", () => {
  const create = () => {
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
    const calls: Array<{ name: string; request: unknown }> = [];
    const command = alepha.inject(AppInstanceCommand);
    Object.assign(
      alepha.inject(LoreProjectResolver) as unknown as Record<string, unknown>,
      {
        projects: { getProjectBySlug: async () => ({ id: 7 }) },
      },
    );
    Object.assign(command as unknown as Record<string, unknown>, {
      machineApi: {
        listMachines: async () => ({
          items: [
            { id: "e2", slug: "cheap" },
            { id: "e1", slug: "vps-ovh" },
          ],
        }),
      },
      appApi: {
        createApp: async (request: { body: { app: string; env: string } }) => {
          calls.push({ name: "create", request });
          return { app: request.body.app, env: request.body.env };
        },
        updateApp: async (request: {
          params: { app: string; env: string };
          body: Record<string, unknown>;
        }) => {
          calls.push({ name: "update", request });
          return { ...request.params, ...request.body };
        },
        moveApp: async (request: { params: { app: string } }) => {
          calls.push({ name: "move", request });
          return {
            app: request.params.app,
            envs: ["production", "staging"],
            artifacts: 3,
            errors: 1,
          };
        },
      },
    });
    const run = async (
      sub: "create" | "update" | "move",
      argv: string | string[],
    ) => {
      await alepha.inject(CliProvider).run(command[sub] as never, { argv });
    };
    return { run, printed, calls };
  };

  it("creates the copy and points it at the machine the slug names", async ({
    expect,
  }) => {
    const { run, printed, calls } = create();
    await run("create", "--app myapp --env production --machine vps-ovh");
    expect(calls).toEqual([
      {
        name: "create",
        request: {
          params: { projectId: 7 },
          body: { app: "myapp", env: "production" },
        },
      },
      {
        name: "update",
        request: {
          params: { projectId: 7, app: "myapp", env: "production" },
          body: { machineId: "e1" },
        },
      },
    ]);
    expect(printed.join("\n")).toContain("Created myapp/production on vps-ovh");
  });

  it("refuses an unknown slug before creating anything, naming the lent ones", async ({
    expect,
  }) => {
    const { run, calls } = create();
    await expect(
      run("create", "--app myapp --env production --machine nope"),
    ).rejects.toThrow("It has: cheap, vps-ovh");
    expect(calls).toEqual([]);
  });

  it("updates the machine by slug, and still by id", async ({ expect }) => {
    const { run, calls } = create();
    await run("update", "--app myapp --env production --machine cheap");
    await run("update", "--app myapp --env production --machine e1");
    expect(calls.map((call) => call.request)).toEqual([
      {
        params: { projectId: 7, app: "myapp", env: "production" },
        body: { machineId: "e2" },
      },
      {
        params: { projectId: 7, app: "myapp", env: "production" },
        body: { machineId: "e1" },
      },
    ]);
  });

  it("follows a tag with --follow-tag, and stops with an empty one", async ({
    expect,
  }) => {
    const { run, calls } = create();
    await run("update", "--app myapp --env production --follow-tag latest");
    // As a shell passes `--follow-tag ""`: one empty argument.
    await run("update", [
      "--app",
      "myapp",
      "--env",
      "production",
      "--follow-tag",
      "",
    ]);
    expect(calls.map((call) => call.request)).toEqual([
      {
        params: { projectId: 7, app: "myapp", env: "production" },
        body: { followTag: "latest" },
      },
      {
        params: { projectId: 7, app: "myapp", env: "production" },
        body: { followTag: null },
      },
    ]);
  });

  it("refuses --machine and --account together", async ({ expect }) => {
    const { run, calls } = create();
    await expect(
      run(
        "update",
        "--app myapp --env production --machine cheap --account a9",
      ),
    ).rejects.toThrow("not both");
    expect(calls).toEqual([]);
  });

  it("moves a whole app to another project", async ({ expect }) => {
    const { run, printed, calls } = create();
    await run("move", "myapp --to 9");
    expect(calls).toEqual([
      {
        name: "move",
        request: {
          params: { projectId: 7, app: "myapp" },
          body: { projectId: 9 },
        },
      },
    ]);
    expect(printed.join("\n")).toContain(
      "Moved myapp (production, staging) to 9: 3 builds and 1 errors",
    );
  });
});
