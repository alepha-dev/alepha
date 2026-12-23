import { Alepha } from "alepha";
import {
  CliProvider,
  ConsoleOutputProvider,
  MemoryOutputProvider,
} from "alepha/command";
import { ForbiddenError } from "alepha/server";
import {
  FileSystemProvider,
  MemoryFileSystemProvider,
  MemoryShellProvider,
  ShellProvider,
} from "alepha/system";
import { describe, it } from "vitest";

import { ProjectCommand } from "../commands/ProjectCommand.ts";
import { AttachmentUploader } from "../services/AttachmentUploader.ts";
import { LoreProjectResolver } from "../services/LoreProjectResolver.ts";

/**
 * `lore project icon [file]` (#Q6254). The bytes and the file checks are
 * `AttachmentUploader.spec.ts`'s, against a real server.
 */
describe("lore project icon", () => {
  const create = (options: { icon?: string; refused?: boolean } = {}) => {
    const alepha = Alepha.create({
      env: {
        LOG_LEVEL: "error",
        LORE_API_KEY: "k",
        LORE_URL: "https://lore.test",
        HOME: "/nonexistent",
      },
    })
      .with({ provide: FileSystemProvider, use: MemoryFileSystemProvider })
      .with({ provide: ShellProvider, use: MemoryShellProvider })
      .with({ provide: ConsoleOutputProvider, use: MemoryOutputProvider });
    const printed = alepha.inject(MemoryOutputProvider).lines;
    const uploads: string[] = [];
    const updates: unknown[] = [];
    const command = alepha.inject(ProjectCommand);
    Object.assign(
      alepha.inject(LoreProjectResolver) as unknown as Record<string, unknown>,
      { projects: { getProjectBySlug: async () => ({ id: 42 }) } },
    );
    Object.assign(
      alepha.inject(AttachmentUploader) as unknown as Record<string, unknown>,
      {
        uploadProjectIcon: async (path: string) => {
          uploads.push(path);
          return { fileId: "new-icon" };
        },
      },
    );
    Object.assign(command as unknown as Record<string, unknown>, {
      projectApi: {
        getProjectById: async () => ({ id: 42, icon: options.icon }),
        updateProjectById: async (request: {
          body: { icon: string | null };
        }) => {
          if (options.refused) {
            throw new ForbiddenError("Missing permission project:update");
          }
          updates.push(request);
          return { id: 42, icon: request.body.icon ?? undefined };
        },
      },
    });
    const run = async (argv: string) => {
      await alepha
        .inject(CliProvider)
        .run(command.icon as never, { argv, root: "/repo" });
    };
    return { run, printed, uploads, updates };
  };

  it("uploads the file, relative to the directory, then sets it", async ({
    expect,
  }) => {
    const { run, printed, uploads, updates } = create();
    await run("logo.png -p acme");
    expect(uploads).toEqual(["/repo/logo.png"]);
    expect(updates).toEqual([
      { params: { id: 42 }, body: { icon: "new-icon" } },
    ]);
    expect(printed).toEqual([
      "Icon: https://lore.test/api/public/files/new-icon",
    ]);
  });

  it("prints the current icon and changes nothing", async ({ expect }) => {
    const { run, printed, uploads, updates } = create({ icon: "old-icon" });
    await run("-p acme --output json");
    expect(JSON.parse(printed.join("\n"))).toEqual({
      icon: "old-icon",
      url: "https://lore.test/api/public/files/old-icon",
    });
    expect([...uploads, ...updates]).toEqual([]);
  });

  it("says there is none", async ({ expect }) => {
    const { run, printed } = create();
    await run("-p acme");
    expect(printed).toEqual(["No icon."]);
  });

  it("removes it with --clear", async ({ expect }) => {
    const { run, printed, uploads, updates } = create({ icon: "old-icon" });
    await run("-p acme --clear");
    expect(uploads).toEqual([]);
    expect(updates).toEqual([{ params: { id: 42 }, body: { icon: null } }]);
    expect(printed).toEqual(["Icon removed."]);
  });

  it("refuses a file with --clear", async ({ expect }) => {
    const { run, uploads, updates } = create({ icon: "old-icon" });
    await expect(run("logo.png -p acme --clear")).rejects.toThrow("not both");
    expect([...uploads, ...updates]).toEqual([]);
  });

  it("passes on the server's refusal", async ({ expect }) => {
    const { run } = create({ refused: true });
    await expect(run("logo.png -p acme")).rejects.toThrow("project:update");
  });
});
