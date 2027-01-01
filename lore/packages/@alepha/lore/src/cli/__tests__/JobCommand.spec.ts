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

import { JobCommand } from "../commands/JobCommand.ts";
import { PromptCommand } from "../commands/PromptCommand.ts";

/**
 * Chunked `getJobLog` draining across CLI callers (`lore job get --log`,
 * `lore job logs`, and `PromptCommand.follow`, #Q5494).
 */
describe("JobCommand and PromptCommand chunked getJobLog (#Q5494)", () => {
  const create = (
    customChunks?: Array<{
      stdout: string;
      stderr: string;
      next: { stdout: number; stderr: number };
      live: boolean;
      more: boolean;
    }>,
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
    const offsets: Array<{ stdout?: number; stderr?: number }> = [];
    const chunks = customChunks ?? [
      {
        stdout: "part-1\n",
        stderr: "",
        next: { stdout: 7, stderr: 0 },
        live: false,
        more: true,
      },
      {
        stdout: "part-2\n",
        stderr: "err-1\n",
        next: { stdout: 14, stderr: 6 },
        live: false,
        more: false,
      },
    ];
    let index = 0;
    const fakeApi = {
      getJob: async () => ({
        id: "job-1",
        kind: "agent",
        status: "succeeded",
        queuedAt: "2026-12-17T19:00:00.000Z",
        input: { agent: "claude", prompt: "test" },
      }),
      getJobLog: async (req: {
        query: { stdout?: number; stderr?: number };
      }) => {
        offsets.push(req.query);
        const part = chunks[index++] ?? {
          stdout: "",
          stderr: "",
          next: { stdout: 14, stderr: 6 },
          live: false,
          more: false,
        };
        return part;
      },
    };

    const jobs = alepha.inject(JobCommand);
    const prompts = alepha.inject(PromptCommand);
    Object.assign(jobs as unknown as Record<string, unknown>, { api: fakeApi });
    Object.assign(prompts as unknown as Record<string, unknown>, {
      jobs: fakeApi,
    });

    const reset = () => {
      index = 0;
      offsets.length = 0;
      printed.length = 0;
    };
    const run = (command: any, argv: string) =>
      alepha.inject(CliProvider).run(command, { argv });

    return { jobs, prompts, printed, offsets, reset, run };
  };

  it("drains all chunks on lore job get --log, lore job logs, and PromptCommand.follow", async ({
    expect,
  }) => {
    const { jobs, prompts, printed, offsets, reset, run } = create();

    // 1) lore job get --log --output json
    await run(jobs.get, "job-1 --log --output json");
    expect(offsets).toEqual([
      { stdout: 0, stderr: 0 },
      { stdout: 7, stderr: 0 },
    ]);
    const parsed = JSON.parse(printed.join("\n")) as {
      stdout: string;
      stderr: string;
    };
    expect(parsed.stdout).toBe("part-1\npart-2\n");
    expect(parsed.stderr).toBe("err-1\n");

    // 2) lore job logs (non-follow)
    reset();
    await run(jobs.logs, "job-1");
    expect(offsets).toEqual([
      { stdout: 0, stderr: 0 },
      { stdout: 7, stderr: 0 },
    ]);
    expect(printed.join("\n")).toBe("part-1\npart-2\nerr-1");

    // 3) PromptCommand.follow (drains chunks even when live: false)
    reset();
    await prompts.follow("job-1", (line) => printed.push(line));
    expect(offsets).toEqual([
      { stdout: 0, stderr: 0 },
      { stdout: 7, stderr: 0 },
    ]);
    expect(printed).toEqual([
      "part-1",
      "part-2",
      "err-1",
      "Job job-1 succeeded",
    ]);
  });

  it("preserves lines split mid-line across chunks without injecting newlines", async ({
    expect,
  }) => {
    const { jobs, prompts, printed, reset, run } = create([
      {
        stdout: "first-half-",
        stderr: "",
        next: { stdout: 11, stderr: 0 },
        live: false,
        more: true,
      },
      {
        stdout: "second-half\n",
        stderr: "",
        next: { stdout: 23, stderr: 0 },
        live: false,
        more: false,
      },
    ]);

    await run(jobs.logs, "job-1");
    expect(printed).toEqual(["first-half-second-half"]);

    reset();
    await prompts.follow("job-1", (line) => printed.push(line));
    expect(printed).toEqual(["first-half-second-half", "Job job-1 succeeded"]);
  });

  it("says a job its machine has not picked up waits for it, not that it runs (#Q6536)", async ({
    expect,
  }) => {
    const { jobs, printed, run } = create();
    const api = (jobs as unknown as { api: Record<string, unknown> }).api;
    const answer = (awaitsMachine: boolean) => {
      api.getJob = async () => ({
        id: "job-1",
        kind: "agent",
        status: "running",
        ...(awaitsMachine ? { awaitsMachine } : {}),
        queuedAt: "2026-12-29T19:00:00.000Z",
        input: {},
      });
    };
    const statusLine = () => printed.find((line) => line.includes("Status"));

    answer(true);
    await run(jobs.get, "job-1");
    expect(statusLine()).toContain("waiting for its machine");
    expect(statusLine()).not.toContain("running");

    printed.length = 0;
    answer(false);
    await run(jobs.get, "job-1");
    expect(statusLine()).toContain("running");
  });

  it("names the job an ended one's session went on in (#Q6825)", async ({
    expect,
  }) => {
    const { jobs, printed, run } = create();
    const api = (jobs as unknown as { api: Record<string, unknown> }).api;
    api.getJob = async () => ({
      id: "job-1",
      kind: "agent",
      status: "failed",
      latestJobId: "job-2",
      queuedAt: "2026-12-29T19:00:00.000Z",
      input: {},
    });
    await run(jobs.get, "job-1");
    expect(printed.find((line) => line.includes("Continued in"))).toContain(
      "job-2",
    );
  });

  it("supports --after-stdout and --after-stderr on lore job get (#Q5535)", async ({
    expect,
  }) => {
    const { jobs, printed, offsets, run } = create([
      {
        stdout: "tail-out\n",
        stderr: "tail-err\n",
        next: { stdout: 16, stderr: 11 },
        live: false,
        more: false,
      },
    ]);

    await run(
      jobs.get,
      "job-1 --after-stdout 7 --after-stderr 2 --output json",
    );
    expect(offsets).toEqual([{ stdout: 7, stderr: 2 }]);
    const parsed = JSON.parse(printed.join("\n")) as {
      stdout: string;
      stderr: string;
      next: { stdout: number; stderr: number };
      more: boolean;
    };
    expect(parsed.stdout).toBe("tail-out\n");
    expect(parsed.stderr).toBe("tail-err\n");
    expect(parsed.next).toEqual({ stdout: 16, stderr: 11 });
    expect(parsed.more).toBe(false);
  });
});
