import { Alepha, z } from "alepha";
import { describe, it } from "vitest";

import { $command } from "../primitives/$command.ts";
import { CliProvider } from "../providers/CliProvider.ts";
import { ConsoleOutputProvider } from "../providers/ConsoleOutputProvider.ts";
import { MemoryOutputProvider } from "../providers/MemoryOutputProvider.ts";

class DashCommands {
  public received: { args?: unknown; flags?: Record<string, unknown> } = {};

  read = $command({
    name: "read",
    args: z.text({ title: "source" }).optional(),
    flags: z.object({ out: z.text().optional() }),
    handler: async ({ args, flags }) => {
      this.received = { args, flags };
    },
  });
}

/**
 * A lone `-` is an argument, by Unix convention "read stdin"
 * (`cat brief.md | lore agent run -`), never a flag with no name.
 */
describe("CliProvider lone dash", () => {
  const run = async (argv: string[]) => {
    const alepha = Alepha.create().with({
      provide: ConsoleOutputProvider,
      use: MemoryOutputProvider,
    });
    const commands = alepha.inject(DashCommands);
    await alepha.inject(CliProvider).run(commands.read, { argv });
    return commands.received;
  };

  it("takes a lone - as the positional argument", async ({ expect }) => {
    expect(await run(["-", "--out", "x"])).toEqual({
      args: "-",
      flags: { out: "x" },
    });
  });

  it("takes a lone - as a flag's value", async ({ expect }) => {
    expect((await run(["--out", "-"])).flags).toEqual({ out: "-" });
  });
});
