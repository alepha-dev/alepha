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

import { MachineCommand } from "../commands/MachineCommand.ts";

/**
 * `lore machine default`: the machine jobs take, or with `--ci` the one
 * pipelines try first (#Q6644); and `lore machine runs`, its New runs value
 * (#Q6749).
 */
describe("lore machine default", () => {
  const machine = (slug: string, more: Record<string, unknown> = {}) => ({
    id: `id-${slug}`,
    slug,
    home: true,
    online: true,
    enrolled: true,
    modules: [],
    ...more,
  });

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
    const sent: unknown[] = [];
    const command = alepha.inject(MachineCommand);
    Object.assign(command as unknown as Record<string, unknown>, {
      projects: { named: async () => ({ projectId: 7 }) },
      api: {
        setDefaultMachine: async (request: unknown) => {
          sent.push({ setDefaultMachine: request });
          return machine("web-1", { default: true, newRuns: "auto" });
        },
        setMachineNewRuns: async (request: {
          params: { machine: string };
          body: { newRuns: string };
        }) => {
          sent.push({ setMachineNewRuns: request });
          return machine(request.params.machine, {
            newRuns: request.body.newRuns,
          });
        },
        setDefaultCiMachine: async (request: {
          body: { machineId: string | null };
        }) => {
          sent.push({ setDefaultCiMachine: request });
          return { defaultCiMachineId: request.body.machineId && "id-web-2" };
        },
        listMachines: async () => ({
          items: [
            machine("web-1", { default: true, newRuns: "auto" }),
            machine("web-2", { defaultCi: true, newRuns: "spare" }),
          ],
        }),
      },
    });
    const run = (argv: string, name: "default" | "list" | "runs" = "default") =>
      alepha.inject(CliProvider).run(command[name] as any, { argv });
    const lines = alepha.inject(MemoryOutputProvider).lines;
    return { run, sent, lines };
  };

  it("sets the default machine, as before", async ({ expect }) => {
    const { run, sent, lines } = create();
    await run("web-1");
    expect(sent).toEqual([
      { setDefaultMachine: { params: { projectId: 7, machine: "web-1" } } },
    ]);
    expect(lines.join("\n")).toContain(
      "web-1 is the project's default machine",
    );
  });

  it("sets and clears the default CI machine with --ci", async ({ expect }) => {
    const { run, sent, lines } = create();
    await run("id-web-2 --ci");
    await run("--ci --clear");
    expect(sent).toEqual([
      {
        setDefaultCiMachine: {
          params: { projectId: 7 },
          body: { machineId: "id-web-2" },
        },
      },
      {
        setDefaultCiMachine: {
          params: { projectId: 7 },
          body: { machineId: null },
        },
      },
    ]);
    expect(lines.join("\n")).toContain(
      "web-2 is the project's default CI machine",
    );
  });

  it("refuses --clear without --ci or with a machine, and no machine at all", async ({
    expect,
  }) => {
    const { run, sent } = create();
    for (const argv of ["--clear", "web-1 --clear", "web-1 --ci --clear"]) {
      await expect(run(argv)).rejects.toThrow(/--clear goes with --ci/);
    }
    await expect(run("")).rejects.toThrow(/Name the machine/);
    await expect(run("--ci")).rejects.toThrow(/or pass --clear/);
    expect(sent).toEqual([]);
  });

  it("lists each machine's New runs value and the default CI machine", async ({
    expect,
  }) => {
    const { run, lines } = create();
    await run("", "list");
    const text = lines.join("\n");
    expect(text).toMatch(/web-1.*\(auto\)/);
    expect(text).toMatch(/web-2.*\(spare\).*\(default CI\)/);
  });

  it("sets a machine's New runs value, and refuses any other word", async ({
    expect,
  }) => {
    const { run, sent, lines } = create();
    await run("web-2 named", "runs");
    expect(sent).toEqual([
      {
        setMachineNewRuns: {
          params: { projectId: 7, machine: "web-2" },
          body: { newRuns: "named" },
        },
      },
    ]);
    expect(lines.join("\n")).toContain(
      "web-2 takes only the runs that name it in this project",
    );
    await expect(run("web-2 default", "runs")).rejects.toThrow(
      /one of auto, spare, named/,
    );
    expect(sent).toHaveLength(1);
  });
});
