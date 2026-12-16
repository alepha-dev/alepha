import type { HostJobController } from "@lore/core/api";
import type {
  AgentHostController,
  AgentRunController,
} from "@lore/prompts/api";
import { $inject, z } from "alepha";
import { $command, ConsoleInputProvider, UsageError } from "alepha/command";
import { $client } from "alepha/server/links";
import { FileSystemProvider } from "alepha/system";

import { LoreClientService } from "../services/LoreClientService.ts";
import { LoreOutput } from "../services/LoreOutput.ts";
import { LoreProjectResolver } from "../services/LoreProjectResolver.ts";
import {
  type LoreRefusalContext,
  LoreRefusals,
} from "../services/LoreRefusals.ts";
import { PromptCommand } from "./PromptCommand.ts";

/**
 * `lore agent hosts`: the machines of the project that run agent jobs
 * (#Q4225), the twin of `agent_hosts`. A prompt runs on one with
 * `lore prompt run` (#Q4282), and `lore job` reads and follows the job.
 * `lore agent default` names the agent a run takes when it names none. The
 * accounts a job signs its agent in with are `lore account`'s.
 */
export class AgentCommand {
  protected readonly client = $inject(LoreClientService);
  protected readonly projects = $inject(LoreProjectResolver);
  protected readonly refusals = $inject(LoreRefusals);
  protected readonly render = $inject(LoreOutput);

  /**
   * ⚠️ Declared after `client`: a field initializer reading a field declared
   * below it sees `undefined`.
   */
  protected readonly hostsApi = $client<AgentHostController>(
    this.client.scope(),
  );
  protected readonly runsApi = $client<AgentRunController>(this.client.scope());
  protected readonly jobsApi = $client<HostJobController>(this.client.scope());
  protected readonly input = $inject(ConsoleInputProvider);
  protected readonly fs = $inject(FileSystemProvider);
  protected readonly prompts = $inject(PromptCommand);

  protected readonly projectFlag = z
    .text({
      aliases: ["p"],
      description: "The project, by slug or id. Defaults to LORE_PROJECT.",
    })
    .optional();

  public readonly defaultAgent = $command({
    name: "default",
    description:
      "Make a host-signed-in agent the project's default: runs that name no account then sign in on the machine itself. An account as the default is `lore account default`",
    args: z.text({
      title: "agent",
      description: "claude, copilot or antigravity",
    }),
    flags: z.object({ project: this.projectFlag, ...LoreOutput.FLAGS }),
    handler: async ({ args, flags, print }) => {
      const context: LoreRefusalContext = {};
      await this.refusals.guard(context, async () => {
        const { projectId } = await this.projects.named(flags.project, context);
        const set = await this.hostsApi.setDefaultHostAgent({
          params: { projectId },
          body: { agent: args },
        });
        this.render.written(
          print,
          flags.output,
          set,
          `${AgentCommand.hostAgentLabel(set.defaultAgent)} is the project's default`,
        );
      });
    },
  });

  /**
   * `Claude (host)`: a host-signed-in agent as Lore names it.
   */
  protected static hostAgentLabel(agent: string): string {
    const names: Record<string, string> = {
      claude: "Claude",
      copilot: "Copilot",
      antigravity: "Antigravity",
    };
    return `${names[agent] ?? agent} (host)`;
  }

  public readonly run = $command({
    name: "run",
    description:
      "Run free text on the project's Agent host, with no saved prompt; prints the job and its page. --wait follows its log",
    args: z
      .text({
        title: "text",
        description: "What the agent is asked, as it is; - reads it from stdin",
        maxLength: 131_072,
      })
      .optional(),
    flags: z.object({
      project: this.projectFlag,
      file: z.text({ description: "Read the text from this file" }).optional(),
      host: z
        .text({
          description: "The Agent host, by slug; absent, the project's default",
        })
        .optional(),
      "agent-account": z
        .text({
          description:
            "The agent account, by name; absent, the project's default. Mutually exclusive with --agent.",
        })
        .optional(),
      agent: z
        .text({
          description:
            "Explicit host-login agent id (e.g. antigravity, claude). Mutually exclusive with --agent-account.",
        })
        .optional(),
      model: z
        .text({ description: "The model; absent, the CLI's default" })
        .optional(),
      ref: z
        .text({
          description:
            "The ref of the repository the agent reads (a branch, a tag, a commit, pull/<n>/head); absent, the default branch",
        })
        .optional(),
      timeout: z
        .integer()
        .min(60)
        .describe("The job's time in seconds; absent, the default (4 h)")
        .optional(),
      idle: z
        .integer()
        .min(60)
        .max(43_200)
        .describe(
          "The job's idle window in seconds: an agent silent that long is poked once, then stopped; absent, 20 min",
        )
        .optional(),
      continue: z
        .text({
          description:
            "A free-text run that failed, timed out or was cancelled: continue it in its workspace, resuming its agent session, with this text",
        })
        .optional(),
      wait: z
        .boolean()
        .describe(
          "Follow the job's log until it ends, and exit with its status",
        )
        .optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print, root }) => {
      const text = await this.textOf(args, flags.file, root);
      const context: LoreRefusalContext = {};
      await this.refusals.guard(context, async () => {
        const { projectId } = await this.projects.named(flags.project, context);
        const started = await this.runsApi.runAgent({
          params: { projectId },
          body: {
            text,
            ...(flags.host ? { host: flags.host } : {}),
            ...(flags["agent-account"]
              ? { agentAccount: flags["agent-account"] }
              : {}),
            ...(flags.agent ? { agent: flags.agent } : {}),
            ...(flags.model ? { model: flags.model } : {}),
            ...(flags.ref ? { ref: flags.ref } : {}),
            ...(flags.timeout ? { timeout: flags.timeout } : {}),
            ...(flags.idle ? { idle: flags.idle } : {}),
            ...(flags.continue ? { continue: flags.continue } : {}),
          },
        });
        const job = await this.jobsApi.getJob({
          params: { jobId: started.jobId },
        });
        const url = started.url.startsWith("http")
          ? started.url
          : `${this.client.hostname()}${started.url}`;
        const facts = {
          jobId: job.id,
          host: job.machineSlug ?? job.machineId ?? "",
          agent: job.input.agent,
          ...(job.input.model ? { model: job.input.model } : {}),
          workspace: job.input.workspace,
          url,
        };
        if (!flags.wait) {
          if (flags.output === "json") {
            this.render.json(print, facts);
            return;
          }
          this.printRun(print, facts);
          print(`Follow it with lore job logs ${job.id} --follow`);
          return;
        }
        this.printRun(print, facts);
        await this.prompts.follow(job.id, print);
      });
    },
  });

  /**
   * The words of a run: the argument, `--file`, or stdin with `-`, exactly
   * one of them.
   */
  protected async textOf(
    arg: string | undefined,
    file: string | undefined,
    root: string,
  ): Promise<string> {
    if (arg !== undefined && file !== undefined) {
      throw new UsageError("Give the text or --file, not both");
    }
    const text =
      file !== undefined
        ? await this.fs.readTextFile(this.fs.resolve(root, file))
        : arg === "-"
          ? await this.input.readAll()
          : (arg ?? "");
    if (!text.trim()) {
      throw new UsageError(
        "Nothing to run: give the text, --file <path>, or - to read stdin",
      );
    }
    return text;
  }

  protected printRun(
    print: (line: string) => void,
    facts: {
      jobId: string;
      host: string;
      agent?: string;
      model?: string;
      workspace?: string;
      url: string;
    },
  ): void {
    print(`Started job ${facts.jobId}`);
    print(`  host       ${facts.host}`);
    print(`  agent      ${facts.agent ?? "?"}`);
    print(`  model      ${facts.model ?? "the agent's default"}`);
    print(`  workspace  ${facts.workspace ?? "?"}`);
    print(`  page       ${facts.url}`);
  }

  public readonly hosts = $command({
    name: "hosts",
    description:
      "The project's Agent hosts, each with its status, whether it is the default, its agent CLIs and the tools its jobs user has",
    flags: z.object({
      project: z
        .text({
          aliases: ["p"],
          description: "The project, by slug or id. Defaults to LORE_PROJECT.",
        })
        .optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ flags, print }) => {
      const context: LoreRefusalContext = {};
      await this.refusals.guard(context, async () => {
        const { projectId } = await this.projects.named(flags.project, context);
        const { items } = await this.hostsApi.listProjectAgentHosts({
          params: { projectId },
        });
        if (flags.output === "json") {
          this.render.json(print, { hosts: items });
          return;
        }
        this.render.list(
          print,
          items.map((host) => {
            const tools = host.tools
              .map((tool) => {
                if (!tool.found) return `${tool.name} missing`;
                const parts = [
                  tool.name,
                  tool.error ? `(${tool.error})` : (tool.version ?? ""),
                ].filter(Boolean);
                if (tool.kind === "agent" && !tool.error) {
                  if (tool.signedIn === true) {
                    parts.push(
                      tool.account
                        ? `signed in as ${tool.account}`
                        : "signed in",
                    );
                    if (tool.quota?.length) {
                      const primary = tool.quota.slice(0, 2);
                      parts.push(
                        `quota: ${primary.map((q) => `${q.label} ${Math.round(q.usedPercent)}%`).join(", ")}`,
                      );
                    }
                  } else if (tool.signIn === "account") {
                    // Signed in per job (#Q5267), whatever the host says.
                    parts.push(`via account ${tool.projectAccount}`);
                  } else if (tool.signedIn === false) {
                    parts.push("signed out on the host");
                  }
                } else if (tool.name === "gh" && tool.signedIn === false) {
                  parts.push("jobs get their own token");
                }
                return parts.join(" ");
              })
              .join("; ");
            return {
              handle: host.slug,
              title: `${host.status ?? "unknown"}${host.default ? ", default" : ""}`,
              fields: [
                host.agents.length
                  ? `agents: ${host.agents.join(", ")}`
                  : "no agent CLI",
                [tools, host.error].filter(Boolean).join(" · "),
              ],
            };
          }),
          undefined,
          "This project has no Agent host.",
        );
      });
    },
  });

  public readonly agent = $command({
    name: "agent",
    description:
      "The project's agent machines; a prompt runs on one with lore prompt run. Accounts are lore account",
    children: [this.hosts, this.run, this.defaultAgent],
    handler: async ({ help }) => {
      help();
    },
  });
}
