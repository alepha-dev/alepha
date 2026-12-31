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

import { AgentCommand } from "../commands/AgentCommand.ts";
import { LoreProjectResolver } from "../services/LoreProjectResolver.ts";

const JOB = "0b5a8c3e-4a51-4c1e-9d6f-2f7d1c9e8a10";

/**
 * `lore agent run` (#Q4674): free text from the argument, a file or stdin,
 * sent with `lore prompt run`'s flags plus `--ref` and `--timeout`, and the
 * job printed with its host, agent, model, workspace and page.
 */
describe("lore agent run", () => {
  const create = () => {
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
      .with({ provide: ConsoleOutputProvider, use: MemoryOutputProvider })
      .with({ provide: ConsoleInputProvider, use: MemoryInputProvider });
    const printed = alepha.inject(MemoryOutputProvider).lines;
    const input = alepha.inject(MemoryInputProvider);
    const fs = alepha.inject(MemoryFileSystemProvider);
    const calls: unknown[] = [];
    const followed: string[] = [];
    const command = alepha.inject(AgentCommand);
    Object.assign(
      alepha.inject(LoreProjectResolver) as unknown as Record<string, unknown>,
      {
        projects: {
          getProjectBySlug: async () => ({ id: 7 }),
        },
      },
    );
    Object.assign(command as unknown as Record<string, unknown>, {
      runsApi: {
        runAgent: async (request: unknown) => {
          calls.push(request);
          return { jobId: JOB, url: `/hello/jobs/${JOB}` };
        },
      },
      jobsApi: {
        getJob: async () => ({
          id: JOB,
          machineId: "h",
          machineSlug: "mac-mini",
          input: {
            agent: "claude",
            model: "claude-opus-5-5",
            workspace: "job-0b5a8c3e",
          },
        }),
      },
      hostsApi: {
        setDefaultHostAgent: async (request: unknown) => {
          calls.push(request);
          return { defaultAgent: "antigravity" };
        },
        listProjectAgentHosts: async () => ({
          items: [
            {
              id: "h",
              slug: "mac-mini",
              status: "available",
              default: true,
              newRuns: "auto",
              slots: { free: 1, total: 2 },
              agents: ["antigravity", "claude"],
              tools: [
                {
                  name: "antigravity",
                  kind: "agent",
                  found: true,
                  version: "1.5.27",
                  signedIn: true,
                  quota: [
                    { label: "5h", usedPercent: 45 },
                    { label: "weekly", usedPercent: 12 },
                  ],
                },
                {
                  name: "claude",
                  kind: "agent",
                  found: true,
                  version: "2.1.332",
                  signedIn: true,
                  account: "dev@example.com",
                },
              ],
            },
          ],
          auto: { machine: "mac-mini" },
        }),
      },
      prompts: {
        follow: async (jobId: string) => {
          followed.push(jobId);
        },
      },
    });
    const run = async (argv: string | string[]) => {
      await alepha.inject(CliProvider).run(command.run as never, { argv });
    };
    const hosts = async (argv: string | string[]) => {
      await alepha.inject(CliProvider).run(command.hosts as never, { argv });
    };
    const defaultAgent = async (argv: string) => {
      await alepha
        .inject(CliProvider)
        .run(command.defaultAgent as never, { argv });
    };
    return {
      run,
      hosts,
      defaultAgent,
      printed,
      calls,
      input,
      fs,
      followed,
      command,
    };
  };

  it("sends the argument with its flags, and prints the job's host, agent, model, workspace and page", async ({
    expect,
  }) => {
    const { run, printed, calls, followed } = create();
    await run([
      "List the dead exports",
      ...`--project hello --host mac-mini --agent-account team --model claude-opus --ref main --timeout 1800`.split(
        " ",
      ),
    ]);
    expect(calls).toEqual([
      {
        params: { projectId: 7 },
        body: {
          text: "List the dead exports",
          host: "mac-mini",
          agentAccount: "team",
          model: "claude-opus",
          ref: "main",
          timeout: 1800,
        },
      },
    ]);
    const out = printed.join("\n");
    expect(out).toContain(`Started job ${JOB}`);
    expect(out).toContain("mac-mini");
    expect(out).toContain("claude-opus-5-5");
    expect(out).toContain("job-0b5a8c3e");
    expect(out).toContain(`https://lore.test/hello/jobs/${JOB}`);
    expect(followed).toEqual([]);
  });

  it("reads the text from --file or from stdin with -, and follows it with --wait", async ({
    expect,
  }) => {
    const { run, calls, input, fs, followed } = create();
    await fs.writeFile("/work/brief.md", "Audit the cart.\n");
    await run("--file /work/brief.md --project hello");
    input.content = "Audit the checkout.\n";
    await run("- --project hello --wait");
    expect(
      calls.map((call) => (call as { body: { text: string } }).body.text),
    ).toEqual(["Audit the cart.\n", "Audit the checkout.\n"]);
    expect(followed).toEqual([JOB]);
  });

  it("refuses nothing to run, and the text with --file", async ({ expect }) => {
    const { run, calls } = create();
    await expect(run("--project hello")).rejects.toThrow("Nothing to run");
    await expect(
      run("words --file /work/brief.md --project hello"),
    ).rejects.toThrow("not both");
    expect(calls).toEqual([]);
  });

  it("passes --agent for host-login runs and prints host sign-in and quota in lore agent hosts (#Q4879)", async ({
    expect,
  }) => {
    const { run, hosts, printed, calls } = create();
    await run([
      "Check status",
      "--project",
      "hello",
      "--agent",
      "antigravity",
      "--model",
      "gemini-4-neon-high",
    ]);
    expect(calls[0]).toMatchObject({
      params: { projectId: 7 },
      body: {
        text: "Check status",
        agent: "antigravity",
        model: "gemini-4-neon-high",
      },
    });
    printed.length = 0;
    await hosts(["--project", "hello"]);
    const out = printed.join("\n");
    expect(out).toContain(
      "antigravity 1.5.27 signed in quota: 5h 45%, weekly 12%",
    );
    expect(out).toContain("claude 2.1.332 signed in as dev@example.com");
    // New runs in place of the default, the lane's free slots, and the
    // machine a run that names none would take (#E274).
    expect(out).toContain("available, auto, 1/2 read slots free");
    expect(out).not.toContain("default");
    expect(out).toContain("A run that names no machine goes to mac-mini");
  });

  it("says that a run that names no machine waits, and why, never an empty host (#E274)", async ({
    expect,
  }) => {
    const { run, printed, command } = create();
    const waits = 'Waits for a free machine: Machine "mac-mini" is offline';
    Object.assign(command as unknown as Record<string, unknown>, {
      runsApi: {
        runAgent: async () => ({
          jobId: JOB,
          url: `/hello/jobs/${JOB}`,
          waits,
        }),
      },
      jobsApi: {
        getJob: async () => ({
          id: JOB,
          input: { agent: "claude", workspace: "job-0b5a8c3e" },
        }),
      },
    });
    await run("Check status --project hello");
    expect(printed.join("\n")).toContain(`host       none yet: ${waits}`);
  });

  it("makes a host-signed-in agent the project's default with lore agent default (#Q4914)", async ({
    expect,
  }) => {
    const { defaultAgent, printed, calls } = create();

    await defaultAgent("antigravity --project hello");

    expect(calls).toEqual([
      { params: { projectId: 7 }, body: { agent: "antigravity" } },
    ]);
    expect(printed.join("\n")).toContain(
      "Antigravity (host) is the project's default",
    );
  });
});
