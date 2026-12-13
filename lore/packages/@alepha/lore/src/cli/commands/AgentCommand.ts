import type {
  HostJobController,
  ProjectAgentAccountController,
} from "@lore/core/api";
import type {
  AgentHostController,
  AgentRunController,
} from "@lore/prompts/api";
import { $inject, AlephaError, z } from "alepha";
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
import { LoreSecretInput } from "../services/LoreSecretInput.ts";
import { PromptCommand } from "./PromptCommand.ts";

/**
 * `lore agent hosts`: the project's Agent hosts (#Q4225), the twin of
 * `agent_hosts`. A prompt runs on one with `lore prompt run` (#Q4282), and
 * `lore job` reads and follows the job.
 *
 * `lore agent account ...` (#Q4638): the project's agent accounts, what its
 * jobs sign an agent CLI in with. `add` reads the token or key without ever
 * printing it, from stdin or the terminal, never from an argument; the other
 * commands name an account and are the `agent_account_*` MCP tools' twins.
 * There is no MCP twin of `add`: a secret passed to a tool lands in the
 * agent's transcript. Deprecated since #Q4961 in favour of `lore account`,
 * which acts on the same rows; #E207 removes it.
 */
export class AgentCommand {
  /**
   * How each kind of account reads in a line (#Q4648).
   */
  public static readonly KIND_LABEL: Record<string, string> = {
    subscription: "subscription",
    api_key: "API key",
    github_token: "GitHub token, Copilot",
  };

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
  protected readonly accountsApi = $client<ProjectAgentAccountController>(
    this.client.scope(),
  );
  protected readonly runsApi = $client<AgentRunController>(this.client.scope());
  protected readonly jobsApi = $client<HostJobController>(this.client.scope());
  protected readonly secrets = $inject(LoreSecretInput);
  protected readonly input = $inject(ConsoleInputProvider);
  protected readonly fs = $inject(FileSystemProvider);
  protected readonly prompts = $inject(PromptCommand);

  protected readonly projectFlag = z
    .text({
      aliases: ["p"],
      description: "The project, by slug or id. Defaults to LORE_PROJECT.",
    })
    .optional();

  /**
   * Runs one account command against the project its flag names.
   */
  protected async inProject(
    flag: string | undefined,
    run: (projectId: number) => Promise<void>,
  ): Promise<void> {
    const context: LoreRefusalContext = {};
    await this.refusals.guard(context, async () => {
      const { projectId } = await this.projects.named(flag, context);
      await run(projectId);
    });
  }

  public readonly accountAdd = $command({
    name: "add",
    description:
      "Add an agent account: --claude for a subscription token (claude setup-token), --api-key for an Anthropic API key, --copilot for a fine-grained GitHub token with the Copilot permission. The secret is read from stdin or typed at the terminal without echo, never from an argument, and never printed",
    args: z.text({ title: "name", description: "The account's name" }),
    flags: z.object({
      project: this.projectFlag,
      claude: z
        .boolean()
        .describe("A Claude subscription token from `claude setup-token`")
        .optional(),
      "api-key": z.boolean().describe("An Anthropic API key").optional(),
      copilot: z
        .boolean()
        .describe(
          "A fine-grained GitHub token with the Copilot permission, for GitHub Copilot CLI",
        )
        .optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print }) => {
      const named = [flags.claude, flags["api-key"], flags.copilot].filter(
        Boolean,
      ).length;
      if (named !== 1) {
        throw new AlephaError(
          "Name the kind of secret: --claude, --api-key or --copilot",
        );
      }
      const kind = flags.claude
        ? "subscription"
        : flags.copilot
          ? "github_token"
          : "api_key";
      await this.inProject(flags.project, async (projectId) => {
        if (flags.claude) {
          // `claude setup-token` is an interactive screen that prints the
          // token at its end and cannot run from a shell with no terminal,
          // so the member runs it and types (or pastes) the token here.
          print(
            "Run `claude setup-token` in a terminal, then paste the token it prints.",
          );
        }
        if (flags.copilot) {
          // A classic `ghp_` token does not sign Copilot CLI in.
          print(
            "Create a fine-grained GitHub token with the Copilot permission, then paste it.",
          );
        }
        const secret = await this.secrets.read(
          flags["api-key"] ? "API key (hidden): " : "Token (hidden): ",
        );
        const created = await this.accountsApi.createAgentAccount({
          params: { projectId },
          body: { name: args, kind, secret },
        });
        this.render.written(
          print,
          flags.output,
          created,
          `Added the agent account ${created.name} (${AgentCommand.KIND_LABEL[created.kind]}, ...${created.hint})${created.isDefault ? ", the project's default" : ""}`,
        );
      });
    },
  });

  public readonly accountList = $command({
    name: "list",
    description:
      "The agent accounts the project's jobs may sign in with: its own and the ones lent to it",
    flags: z.object({ project: this.projectFlag, ...LoreOutput.FLAGS }),
    handler: async ({ flags, print }) => {
      await this.inProject(flags.project, async (projectId) => {
        const { items, defaultAgent } =
          await this.accountsApi.listAgentAccounts({
            params: { projectId },
          });
        if (flags.output === "json") {
          this.render.json(print, {
            accounts: items,
            ...(defaultAgent ? { defaultAgent } : {}),
          });
          return;
        }
        if (defaultAgent) {
          // A host agent is the default (#Q4914): no account is.
          print(
            `Default: ${AgentCommand.hostAgentLabel(defaultAgent)}, on the Agent host's own sign-in`,
          );
        }
        this.render.list(
          print,
          items.map((account) => ({
            handle: account.name,
            title: [
              AgentCommand.KIND_LABEL[account.kind],
              `...${account.hint}`,
              ...(account.isDefault ? ["default"] : []),
              ...(account.revokedAt ? ["revoked"] : []),
            ].join(", "),
            fields: [
              account.isHome
                ? `lent to: ${account.lentTo?.length ? account.lentTo.map((it) => it.slug ?? it.title).join(", ") : "none"}`
                : `lent by ${account.home.slug ?? account.home.title}`,
              ...(account.lastUsedAt
                ? [`last used ${account.lastUsedAt}`]
                : []),
            ],
          })),
          undefined,
          "This project has no agent account: lore agent account add <name> --claude",
        );
      });
    },
  });

  public readonly accountDefault = $command({
    name: "default",
    description:
      "Make an agent account, own or lent, the project's default, or with --agent a host-signed-in agent, <Agent> (host), run on the Agent host's own sign-in",
    args: z
      .text({ title: "name", description: "The account's name" })
      .optional(),
    flags: z.object({
      project: this.projectFlag,
      agent: z
        .text({ maxLength: 32 })
        .describe(
          "A host-signed-in agent as the default instead of an account: claude, copilot or antigravity",
        )
        .optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print }) => {
      if (Boolean(args) === Boolean(flags.agent)) {
        throw new UsageError(
          "Name an account, or pass --agent <id> for a host agent: exactly one",
        );
      }
      await this.inProject(flags.project, async (projectId) => {
        if (flags.agent) {
          // A host agent as the default (#Q4914), in place of any account.
          const set = await this.accountsApi.setDefaultHostAgent({
            params: { projectId },
            body: { agent: flags.agent },
          });
          this.render.written(
            print,
            flags.output,
            set,
            `${AgentCommand.hostAgentLabel(set.defaultAgent)} is the project's default: runs that name no account sign in on the Agent host`,
          );
          return;
        }
        const updated = await this.accountsApi.setDefaultAgentAccount({
          params: { projectId, account: args! },
        });
        this.render.written(
          print,
          flags.output,
          updated,
          `${updated.name} is the project's default agent account`,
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

  public readonly accountRename = $command({
    name: "rename",
    description: "Rename an agent account of this project",
    args: z.tuple([
      z.text({ title: "name", description: "The account's name" }),
      z.text({ title: "new-name", description: "Its new name" }),
    ]),
    flags: z.object({ project: this.projectFlag, ...LoreOutput.FLAGS }),
    handler: async ({ args, flags, print }) => {
      const [name, next] = args;
      await this.inProject(flags.project, async (projectId) => {
        const updated = await this.accountsApi.renameAgentAccount({
          params: { projectId, account: name },
          body: { name: next },
        });
        this.render.written(
          print,
          flags.output,
          updated,
          `Renamed ${name} to ${updated.name}`,
        );
      });
    },
  });

  public readonly accountLend = $command({
    name: "lend",
    description:
      "Lend an agent account of this project to another one: its jobs then run with the account's token",
    args: z.tuple([
      z.text({ title: "name", description: "The account's name" }),
      z.text({
        title: "project",
        description: "The project it is lent to, by slug or id",
      }),
    ]),
    flags: z.object({ project: this.projectFlag, ...LoreOutput.FLAGS }),
    handler: async ({ args, flags, print }) => {
      const [name, borrower] = args;
      await this.inProject(flags.project, async (projectId) => {
        const context: LoreRefusalContext = {};
        const { projectId: borrowerId } = await this.projects.named(
          borrower,
          context,
        );
        const updated = await this.accountsApi.lendAgentAccount({
          params: { projectId, account: name },
          body: { projectId: borrowerId },
        });
        this.render.written(
          print,
          flags.output,
          updated,
          `Lent ${updated.name} to ${borrower}`,
        );
      });
    },
  });

  /**
   * `lore agent account move` (#Q4672): give an account another home, as
   * `lore host move` does a host. Its token, id and loans stay.
   */
  public readonly accountMove = $command({
    name: "move",
    description:
      "Move an agent account of this project to another project; its token and its loans stay",
    args: z.text({ title: "name", description: "The account's name" }),
    flags: z.object({
      project: this.projectFlag,
      to: z.text({ description: "The project it moves to, by slug or id" }),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print }) => {
      await this.inProject(flags.project, async (projectId) => {
        const context: LoreRefusalContext = {};
        const { projectId: targetId } = await this.projects.named(
          flags.to,
          context,
        );
        const result = await this.accountsApi.moveAgentAccount({
          params: { projectId, account: args },
          body: { projectId: targetId },
        });
        if (flags.output === "json") {
          this.render.json(print, result);
          return;
        }
        const lentTo = result.account.lentTo ?? [];
        print(`Moved ${result.account.name} to ${flags.to}.`);
        print(
          lentTo.length
            ? `Still lent to: ${lentTo.map((loan) => loan.slug ?? loan.title).join(", ")}.`
            : "It is lent to no project.",
        );
        if (result.wasDefault) {
          print(
            `It was the default account of ${result.from.slug ?? result.from.title}, which now runs its jobs with its next account.`,
          );
        }
      });
    },
  });

  public readonly accountUnlend = $command({
    name: "unlend",
    description:
      "End a loan of an agent account, from its home project or from the borrower",
    args: z.tuple([
      z.text({ title: "name", description: "The account's name" }),
      z.text({
        title: "project",
        description: "The borrowing project, by slug or id",
      }),
    ]),
    flags: z.object({ project: this.projectFlag, ...LoreOutput.FLAGS }),
    handler: async ({ args, flags, print }) => {
      const [name, borrower] = args;
      await this.inProject(flags.project, async (projectId) => {
        const context: LoreRefusalContext = {};
        const { projectId: borrowerId } = await this.projects.named(
          borrower,
          context,
        );
        const answer = await this.accountsApi.unlendAgentAccount({
          params: { projectId, account: name, borrowerId },
        });
        this.render.written(
          print,
          flags.output,
          answer,
          `${name} is no longer lent to ${borrower}`,
        );
      });
    },
  });

  public readonly accountRevoke = $command({
    name: "revoke",
    description:
      "Revoke an agent account: kept as a record, never usable again; jobs that would use it fail",
    args: z.text({ title: "name", description: "The account's name" }),
    flags: z.object({ project: this.projectFlag, ...LoreOutput.FLAGS }),
    handler: async ({ args, flags, print }) => {
      await this.inProject(flags.project, async (projectId) => {
        const updated = await this.accountsApi.revokeAgentAccount({
          params: { projectId, account: args },
        });
        this.render.written(
          print,
          flags.output,
          updated,
          `Revoked ${updated.name}: revoke the token on Anthropic's side too`,
        );
      });
    },
  });

  public readonly accountDelete = $command({
    name: "delete",
    description: "Delete an agent account and its loans",
    args: z.text({ title: "name", description: "The account's name" }),
    flags: z.object({ project: this.projectFlag, ...LoreOutput.FLAGS }),
    handler: async ({ args, flags, print }) => {
      await this.inProject(flags.project, async (projectId) => {
        const answer = await this.accountsApi.deleteAgentAccount({
          params: { projectId, account: args },
        });
        this.render.written(print, flags.output, answer, `Deleted ${args}`);
      });
    },
  });

  /**
   * `lore agent run` (#Q4674): free text to the project's Agent host, with
   * no saved prompt, the twin of `agent_run`. The words come as the
   * argument, from `--file`, or from stdin with `-`. Its flags are
   * `lore prompt run`'s, less a saved prompt's own (`--fix`, `--trust`, the
   * args), plus `--ref` and `--timeout`, which a saved prompt carries.
   */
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
      await this.inProject(flags.project, async (projectId) => {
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
          host: job.hostSlug ?? job.hostId,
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

  public readonly account = $command({
    name: "account",
    description:
      "Deprecated, use lore account: the project's agent accounts, what its jobs sign an agent CLI in with",
    children: [
      this.accountAdd,
      this.accountList,
      this.accountDefault,
      this.accountRename,
      this.accountLend,
      this.accountMove,
      this.accountUnlend,
      this.accountRevoke,
      this.accountDelete,
    ],
    handler: async ({ help }) => {
      help();
    },
  });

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
                  } else if (tool.signedIn === false) {
                    parts.push("signed out");
                  }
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
      "The project's Agent hosts and agent accounts; a prompt runs on one with lore prompt run",
    children: [this.hosts, this.run, this.account],
    handler: async ({ help }) => {
      help();
    },
  });
}
