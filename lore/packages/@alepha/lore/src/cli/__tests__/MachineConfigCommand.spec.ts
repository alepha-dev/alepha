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
 * `lore machine config set`: the configuration typed inline is as long as the
 * machine needs it to be.
 */
describe("lore machine config set", () => {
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
    const sent: any[] = [];
    const command = alepha.inject(MachineCommand);
    Object.assign(command as unknown as Record<string, unknown>, {
      projects: { named: async () => ({ projectId: 7 }) },
      api: {
        configureMachine: async (request: unknown) => {
          sent.push(request);
          return { revision: 2 };
        },
      },
    });
    const run = async (argv: string) => {
      await alepha.inject(CliProvider).run(command.configSet as any, { argv });
    };
    return { run, sent };
  };

  it("takes an inline JSON over 255 characters (#Q6131)", async ({
    expect,
  }) => {
    const config = { apps: { enabled: true, baseDomain: "a".repeat(2000) } };
    const { run, sent } = create();

    await run(`web-1 ${JSON.stringify(config)}`);

    expect(sent).toEqual([
      { params: { projectId: 7, machine: "web-1" }, body: { config } },
    ]);
  });
});
