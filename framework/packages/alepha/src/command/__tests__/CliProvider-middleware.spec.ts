import { Alepha, AlephaError, createMiddleware, z } from "alepha";
import {
  LogDestinationProvider,
  MemoryDestinationProvider,
} from "alepha/logger";
import { describe, it } from "vitest";

import {
  $command,
  $commandMiddleware,
  CliProvider,
  CommandError,
  CommandPrimitive,
  ConsoleOutputProvider,
  cliOptions,
  createCommandMiddleware,
  MemoryOutputProvider,
} from "../index.ts";

const $projectFlag = () =>
  createCommandMiddleware({
    name: "$projectFlag",
    flags: z.object({
      project: z
        .text({
          aliases: ["p"],
          description: "Target project slug.",
        })
        .optional(),
    }),
  });

describe("$command middleware and flag-providing use:", () => {
  it("preserves side = 'boot' while extending PipelinePrimitive", ({
    expect,
  }) => {
    expect(CommandPrimitive.side).toBe("boot");
  });

  it("merges flag-providing middleware flags into command.flags and types handler({ flags })", async ({
    expect,
  }) => {
    const seen: Array<{ project?: string; status?: string }> = [];

    class Commands {
      list = $command({
        name: "list",
        description: "List items",
        use: [$projectFlag()],
        flags: z.object({
          status: z.text({ description: "Status filter." }).optional(),
        }),
        handler: async ({ flags }) => {
          seen.push({ project: flags.project, status: flags.status });
        },
      });

      info = $command({
        name: "info",
        description: "Show project info",
        use: [$projectFlag()],
        handler: async ({ flags }) => {
          seen.push({ project: flags.project });
        },
      });

      override = $command({
        name: "override",
        description: "Override project description",
        use: [$projectFlag()],
        flags: z.object({
          project: z
            .text({ aliases: ["p"], description: "Custom project help." })
            .optional(),
        }),
        handler: async ({ flags }) => {
          seen.push({ project: flags.project });
        },
      });
    }

    const alepha = Alepha.create({ env: { NO_COLOR: "true" } }).with({
      provide: ConsoleOutputProvider,
      use: MemoryOutputProvider,
    });
    const commands = alepha.inject(Commands);
    const cli = alepha.inject(CliProvider);
    const out = alepha.inject(MemoryOutputProvider);

    // Merged into command.flags.shape
    expect(Object.keys(commands.list.flags.shape).sort()).toEqual([
      "project",
      "status",
    ]);
    expect(Object.keys(commands.info.flags.shape)).toEqual(["project"]);

    // Runs via CliProvider.run() WITHOUT alepha.start()
    await cli.run(commands.list, "-p acme --status open");
    await cli.run(commands.info, "--project beta");
    await cli.run(commands.override, "-p gamma");

    expect(seen).toEqual([
      { project: "acme", status: "open" },
      { project: "beta" },
      { project: "gamma" },
    ]);

    // Help renders middleware-provided flags and command overrides
    cli.printHelp(commands.list);
    expect(out.text).toContain("-p, --project");
    expect(out.text).toContain("Target project slug.");

    out.lines.length = 0;
    cli.printHelp(commands.override);
    expect(out.text).toContain("Custom project help.");
  });

  it("runs per-command use: and CLI-wide $commandMiddleware in both executeCommand and CliProvider.run without alepha.start()", async ({
    expect,
  }) => {
    const order: string[] = [];

    const traceMiddleware = (label: string) =>
      createMiddleware({
        name: label,
        handler:
          ({ next }) =>
          async (...args) => {
            order.push(`before:${label}`);
            try {
              return await next(...args);
            } finally {
              order.push(`after:${label}`);
            }
          },
      });

    const translateErrors = () =>
      createMiddleware({
        name: "translateErrors",
        handler:
          ({ next }) =>
          async (...args) => {
            try {
              return await next(...args);
            } catch (error) {
              if (error instanceof AlephaError && error.message === "denied") {
                throw new CommandError(
                  { exitCode: 4 },
                  { message: "Translated refusal", cause: error },
                );
              }
              throw error;
            }
          },
      });

    class Interceptors {
      global = $commandMiddleware({
        use: [traceMiddleware("global"), translateErrors()],
        exclude: ["excluded"],
      });
    }

    class Commands {
      work = $command({
        name: "work",
        use: [traceMiddleware("local")],
        handler: async () => {
          order.push("handler");
        },
      });

      fail = $command({
        name: "fail",
        handler: async () => {
          throw new AlephaError("denied");
        },
      });

      excluded = $command({
        name: "excluded",
        handler: async () => {
          order.push("excluded");
          throw new AlephaError("denied");
        },
      });
    }

    // 1. CliProvider.run() without alepha.start()
    const runAlepha = Alepha.create({ env: { NO_COLOR: "true" } })
      .with(Interceptors)
      .with(Commands);
    const cli = runAlepha.inject(CliProvider);
    const cmds = runAlepha.inject(Commands);

    await cli.run(cmds.work);
    expect(order).toEqual([
      "before:global",
      "before:local",
      "handler",
      "after:local",
      "after:global",
    ]);

    const translated = await cli.run(cmds.fail).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(translated).toBeInstanceOf(CommandError);
    expect((translated as CommandError).data.exitCode).toBe(4);
    expect((translated as CommandError).message).toBe("Translated refusal");

    order.length = 0;
    const raw = await cli.run(cmds.excluded).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(raw).toBeInstanceOf(AlephaError);
    expect(raw).not.toBeInstanceOf(CommandError);
    expect(order).toEqual(["excluded"]);

    // 2. executeCommand() via alepha.start()
    order.length = 0;
    const execAlepha = Alepha.create({ env: { NO_COLOR: "true" } })
      .with({ provide: LogDestinationProvider, use: MemoryDestinationProvider })
      .with({ provide: ConsoleOutputProvider, use: MemoryOutputProvider })
      .with(Interceptors)
      .with(Commands);
    execAlepha.store.mut(cliOptions, (old) => ({ ...old, argv: ["work"] }));
    await execAlepha.start();
    expect(order).toEqual([
      "before:global",
      "before:local",
      "handler",
      "after:local",
      "after:global",
    ]);

    // executeCommand() turns translated CommandError into exitCode 4
    const failAlepha = Alepha.create({ env: { NO_COLOR: "true" } })
      .with({ provide: LogDestinationProvider, use: MemoryDestinationProvider })
      .with({ provide: ConsoleOutputProvider, use: MemoryOutputProvider })
      .with(Interceptors)
      .with(Commands);
    failAlepha.store.mut(cliOptions, (old) => ({ ...old, argv: ["fail"] }));
    await failAlepha.start();
    expect(process.exitCode).toBe(4);
    process.exitCode = 0;
    const errors = failAlepha
      .inject(MemoryDestinationProvider)
      .logs.filter((l) => l.level === "ERROR")
      .map((l) => l.message);
    expect(errors).toContain("Translated refusal");
  });

  it("override({ use }) runs the middleware and accepts its flags", async ({
    expect,
  }) => {
    const seen: unknown[] = [];

    class Commands {
      project = $projectFlag();

      list = $command({
        name: "list",
        description: "List items",
        flags: z.object({ status: z.text().optional() }),
        handler: async ({ flags }) => {
          seen.push(flags);
        },
      });
    }

    const alepha = Alepha.create();
    const commands = alepha.inject(Commands);
    commands.list.override({ use: [commands.project] });

    await alepha
      .inject(CliProvider)
      .run(commands.list, "--project acme --status open");
    expect(seen).toEqual([{ project: "acme", status: "open" }]);
  });
});
