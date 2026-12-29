import { Alepha } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import {
  FileSystemProvider,
  MemoryFileSystemProvider,
  MemoryShellProvider,
  ShellProvider,
} from "alepha/system";
import { describe, expect, it } from "vitest";

import {
  $command,
  CliProvider,
  CommandProgress,
  type RunnerMethod,
} from "../index.ts";

class BrokenFileSystem extends MemoryFileSystemProvider {
  public override async appendFile(): Promise<void> {
    throw new TypeError("disk full");
  }
}

describe("CommandProgress", () => {
  const file = "/tmp/progress.ndjson";

  const create = (options: {
    handler: (run: RunnerMethod) => Promise<void>;
    env?: Record<string, string>;
    fs?: typeof MemoryFileSystemProvider;
    progress?: boolean;
  }) => {
    class App {
      public readonly verify = $command({
        name: "verify",
        progress: options.progress ?? true,
        handler: ({ run }) => options.handler(run),
      });
    }
    const alepha = Alepha.create({
      env: {
        LOG_LEVEL: "silent",
        CLI_NAME: "acme",
        ...(options.env ?? { ALEPHA_PROGRESS_FILE: file }),
      },
    })
      .with({
        provide: FileSystemProvider,
        use: options.fs ?? MemoryFileSystemProvider,
      })
      .with({ provide: ShellProvider, use: MemoryShellProvider });
    const app = alepha.inject(App);
    const fs = alepha.inject(FileSystemProvider) as MemoryFileSystemProvider;
    return {
      alepha,
      fs,
      shell: alepha.inject(MemoryShellProvider),
      run: async () => {
        await fs.mkdir("/repo/.git", { recursive: true });
        await fs.mkdir("/repo/apps/web", { recursive: true });
        await alepha
          .inject(CliProvider)
          .run(app.verify, { root: "/repo/apps/web" });
      },
      lines: async () =>
        (await fs.exists(file))
          ? (await fs.readTextFile(file))
              .trim()
              .split("\n")
              .map((line) => JSON.parse(line))
          : [],
    };
  };

  it("writes every step as it starts and ends, and the ones left", async () => {
    const { run, lines } = create({
      handler: async (run) => {
        run.plan(["yarn lint", "Suite"]);
        await run("yarn lint");
        await run("yarn test", { alias: "Suite" });
      },
    });
    await run();

    const steps = (await lines()).filter((line) => line.kind === "steps");
    expect(
      steps.map((line) => [
        line.state,
        ...line.steps.map((step: { state: string }) => step.state),
      ]),
    ).toEqual([
      ["running", "pending", "pending"],
      ["running", "running", "pending"],
      ["running", "passed", "pending"],
      ["running", "passed", "running"],
      ["running", "passed", "passed"],
      ["passed", "passed", "passed"],
    ]);
    expect(steps[0]).toMatchObject({
      v: 1,
      command: "acme verify",
      folder: "apps/web",
    });
    expect(new Set(steps.map((line) => line.run)).size).toBe(1);
    expect(steps.at(-1).steps).toEqual([
      { name: "yarn lint", state: "passed", ms: expect.any(Number) },
      { name: "Suite", state: "passed", ms: expect.any(Number) },
    ]);
  });

  it("lists the steps nobody planned, a parallel group included", async () => {
    const { run, lines } = create({
      handler: async (run) => {
        await run("yarn lint");
        await run(["yarn check:a", "yarn check:b"]);
      },
    });
    await run();

    expect(
      (await lines()).at(-1).steps.map((step: { name: string }) => step.name),
    ).toEqual(["yarn lint", "yarn check:a", "yarn check:b"]);
  });

  it("marks the failed step and the run, and leaves the rest pending", async () => {
    const { run, shell, lines } = create({
      handler: async (run) => {
        run.plan(["yarn lint", "yarn test"]);
        await run("yarn lint");
        await run("yarn test");
      },
    });
    shell.configure({ errors: { "yarn lint": "2 errors" } });
    await expect(run()).rejects.toThrow("Task 'yarn lint' failed");

    const last = (await lines()).at(-1);
    expect(last.state).toBe("failed");
    expect(last.steps.map((step: { state: string }) => step.state)).toEqual([
      "failed",
      "pending",
    ]);
  });

  it("writes the last lines a step printed, without colours", async () => {
    const { run, shell, lines } = create({
      handler: async (run) => {
        await run("yarn test");
      },
    });
    shell.configure({
      outputs: {
        "yarn test": `${Array.from({ length: 9 }, (_, i) => `line ${i}`).join("\n")}\n\u001b[32mdone\u001b[39m\n`,
      },
    });
    await run();

    expect(
      (await lines()).filter((line) => line.kind === "output"),
    ).toMatchObject([
      {
        step: 0,
        lines: ["line 4", "line 5", "line 6", "line 7", "line 8", "done"],
      },
    ]);
  });

  it("writes a talkative step's output every few seconds only", async () => {
    const { alepha, run, lines } = create({
      handler: async (run) => {
        await run({
          name: "yarn test",
          handler: async (step) => {
            for (let i = 0; i < 10; i++) {
              progress.output(step ?? 0, `test ${i}\n`);
              await time.travel(1_000);
            }
          },
        });
      },
    });
    const progress = alepha.inject(CommandProgress);
    const time = alepha.inject(DateTimeProvider);
    await run();

    const outputs = (await lines()).filter((line) => line.kind === "output");
    expect(outputs.length).toBeGreaterThanOrEqual(3);
    expect(outputs.length).toBeLessThanOrEqual(5);
    expect(outputs.at(-1).lines.at(-1)).toBe("test 9");
  });

  it("tells a step's command which step it runs in", async () => {
    const { run, shell, lines } = create({
      env: { ALEPHA_PROGRESS_FILE: file, ALEPHA_PROGRESS_PARENT: "outer:3" },
      handler: async (run) => {
        await run("yarn lint");
        await run("yarn test");
      },
    });
    await run();

    const [first] = await lines();
    expect(first.parent).toBe("outer:3");
    expect(shell.calls.map((call) => call.options.env)).toEqual([
      { ALEPHA_PROGRESS_PARENT: `${first.run}:0` },
      { ALEPHA_PROGRESS_PARENT: `${first.run}:1` },
    ]);
  });

  it("writes nothing without the variable, nor for a command that did not ask", async () => {
    const handler = async (run: RunnerMethod) => {
      run.plan(["yarn lint"]);
      await run("yarn lint");
    };
    const unset = create({ handler, env: {} });
    await unset.run();
    expect(await unset.lines()).toEqual([]);
    expect(unset.shell.calls[0].options.env).toBeUndefined();

    const silent = create({ handler, progress: false });
    await silent.run();
    expect(await silent.lines()).toEqual([]);
  });

  it("does not fail the command when the file cannot be written", async () => {
    const { run, shell } = create({
      fs: BrokenFileSystem,
      handler: async (run) => {
        await run("yarn lint");
      },
    });
    await run();
    expect(shell.wasCalled("yarn lint")).toBe(true);
  });
});
