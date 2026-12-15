import type {
  AccountController,
  ProjectGitHubController,
} from "@lore/core/api";
import type { AccountResource } from "@lore/core/schemas";
import { $inject, z } from "alepha";
import { $command, UsageError } from "alepha/command";
import { $client } from "alepha/server/links";

import { LoreClientService } from "../services/LoreClientService.ts";
import { LoreOutput } from "../services/LoreOutput.ts";
import { LoreProjectResolver } from "../services/LoreProjectResolver.ts";
import {
  type LoreRefusalContext,
  LoreRefusals,
} from "../services/LoreRefusals.ts";
import { LoreSecretInput } from "../services/LoreSecretInput.ts";

/**
 * `lore account ...` (#Q4961, epic #E206): a project's accounts, the
 * Cloudflare, Claude and Copilot credentials it deploys, routes and runs
 * agents with. The twins of the `account_*` MCP tools, plus `create` and
 * `rotate`, which MCP has not: they read the secret from stdin or the
 * terminal without echo, never from an argument, and never print it.
 */
export class AccountCommand {
  protected readonly client = $inject(LoreClientService);
  protected readonly projects = $inject(LoreProjectResolver);
  protected readonly refusals = $inject(LoreRefusals);
  protected readonly render = $inject(LoreOutput);
  protected readonly secrets = $inject(LoreSecretInput);

  /**
   * ⚠️ Declared after `client`: a field initializer reading a field declared
   * below it sees `undefined`.
   */
  protected readonly api = $client<AccountController>(this.client.scope());

  protected readonly github = $client<ProjectGitHubController>(
    this.client.scope(),
  );

  protected readonly projectFlag = z
    .text({
      aliases: ["p"],
      description: "The project, by slug or id. Defaults to LORE_PROJECT.",
    })
    .optional();

  protected readonly nameArg = z.text({
    title: "name",
    description: "The account, by its name in the project, or its id",
  });

  protected readonly capabilitiesFlag = z
    .text({
      maxLength: 100,
      description:
        "Capabilities, comma-separated, among the provider's: agent, deploy, ingress",
    })
    .optional();

  protected readonly toFlag = z.text({
    description: "The other project, by slug or id",
  });

  /**
   * Runs one command against the project its flag names.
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

  protected async otherProject(ref: string): Promise<number> {
    const context: LoreRefusalContext = {};
    const { projectId } = await this.projects.named(ref, context);
    return projectId;
  }

  protected static listOf(value: string | undefined): string[] | undefined {
    if (value === undefined) return undefined;
    return value
      .split(",")
      .map((it) => it.trim())
      .filter(Boolean);
  }

  /**
   * Its quota as its last jobs reported it (#Q5010): each window's use,
   * status and reset, then when it was seen.
   */
  protected static quotaOf(account: AccountResource): string {
    const windows = account.quota ?? [];
    const asOf = windows
      .map((it) => it.seenAt)
      .sort()
      .at(-1);
    return [
      windows
        .map((it) =>
          [
            it.window,
            it.utilization !== undefined
              ? `${Math.round(it.utilization * 100)}%`
              : undefined,
            it.status,
            it.resetsAt ? `resets ${it.resetsAt}` : undefined,
          ]
            .filter(Boolean)
            .join(" "),
        )
        .join("; "),
      asOf ? `(as of ${asOf})` : undefined,
    ]
      .filter(Boolean)
      .join(" ");
  }

  /**
   * One line for an account: its provider, capabilities, hint and status.
   */
  protected static summary(account: AccountResource): string {
    return [
      account.provider,
      account.capabilities.join("+") || "no capability",
      ...(account.hint ? [`...${account.hint}`] : []),
      account.status,
      ...(account.defaultFor.length
        ? [`default for ${account.defaultFor.join(", ")}`]
        : []),
    ].join(", ");
  }

  public readonly list = $command({
    name: "list",
    description:
      "The project's accounts: its own and the ones lent to it, never a secret",
    flags: z.object({
      project: this.projectFlag,
      provider: z
        .text({
          maxLength: 32,
          description: "Only this provider's: cloudflare, claude, copilot",
        })
        .optional(),
      capability: z
        .text({
          maxLength: 32,
          description: "Only the accounts serving this capability here",
        })
        .optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ flags, print }) => {
      await this.inProject(flags.project, async (projectId) => {
        const { items } = await this.api.listAccounts({
          params: { projectId },
          query: {
            ...(flags.provider ? { provider: flags.provider } : {}),
            ...(flags.capability ? { capability: flags.capability } : {}),
          },
        });
        if (flags.output === "json") {
          this.render.json(print, { accounts: items });
          return;
        }
        this.render.list(
          print,
          items.map((account) => ({
            handle: account.name,
            title: AccountCommand.summary(account),
            fields: [
              account.isHome
                ? `lent to: ${account.lentTo?.length ? account.lentTo.map((it) => it.slug ?? it.title).join(", ") : "none"}`
                : `lent by ${account.home.slug ?? account.home.title}`,
              ...(account.lastUsedAt
                ? [`last used ${account.lastUsedAt}`]
                : []),
              ...(account.quota?.length
                ? [`quota: ${AccountCommand.quotaOf(account)}`]
                : []),
              ...(account.exhaustion
                ? [
                    `out of credit since ${account.exhaustion.at}, tried again at ${account.exhaustion.retryAt}`,
                  ]
                : []),
            ],
          })),
          undefined,
          "This project has no account: lore account create <name> --provider cloudflare",
        );
      });
    },
  });

  public readonly get = $command({
    name: "get",
    description: "One account of the project, own or lent, never its secret",
    args: this.nameArg,
    flags: z.object({ project: this.projectFlag, ...LoreOutput.FLAGS }),
    handler: async ({ args, flags, print }) => {
      await this.inProject(flags.project, async (projectId) => {
        const account = await this.api.getAccount({
          params: { projectId, account: args },
        });
        if (flags.output === "json") {
          this.render.json(print, account);
          return;
        }
        this.render.entity(print, {
          fields: [
            ["Name", account.name],
            ["Id", account.id],
            ["Provider", account.provider],
            ["Capabilities", account.capabilities.join(", ")],
            ["Default for", account.defaultFor.join(", ")],
            ["Secret", account.hint ? `...${account.hint}` : undefined],
            [
              "Status",
              account.statusMessage
                ? `${account.status}: ${account.statusMessage}`
                : account.status,
            ],
            [
              "Out of credit",
              account.exhaustion
                ? `since ${account.exhaustion.at}, tried again at ${account.exhaustion.retryAt}: ${account.exhaustion.reason}`
                : undefined,
            ],
            ["Expires", account.expiresAt],
            ["Verified", account.lastVerifiedAt],
            ["Last used", account.lastUsedAt],
            [
              "Quota",
              account.quota?.length
                ? AccountCommand.quotaOf(account)
                : undefined,
            ],
            ["Home", account.home.slug ?? account.home.title],
            [
              "Lent to",
              account.lentTo
                ?.map((it) => it.slug ?? it.title)
                .join(", ") as string,
            ],
          ],
        });
      });
    },
  });

  public readonly create = $command({
    name: "create",
    description:
      "Add an account: --provider cloudflare (with --account-id), claude (with --kind subscription or api_key), copilot, gitlab (with --base-url for a self-hosted GitLab) or github (prints the GitHub App's install link: GitHub's answer creates the account, named after its owner). The secret is read from stdin or typed at the terminal without echo, never from an argument, and never printed",
    args: z.text({ title: "name", description: "The account's name" }),
    flags: z.object({
      project: this.projectFlag,
      provider: z.text({
        maxLength: 32,
        description: "cloudflare, claude, copilot, gitlab or github",
      }),
      kind: z
        .text({
          maxLength: 32,
          description:
            "For claude: subscription (claude setup-token, the default) or api_key",
        })
        .optional(),
      "account-id": z
        .text({
          maxLength: 64,
          description: "For cloudflare: the Cloudflare account id",
        })
        .optional(),
      "base-url": z
        .text({
          maxLength: 2000,
          description:
            "For gitlab: the instance's https address, gitlab.com when absent",
        })
        .optional(),
      "token-scope": z
        .text({
          maxLength: 16,
          description:
            "For gitlab: project (recommended), group or personal: a group or personal token reaches, and lends, every project it sees",
        })
        .optional(),
      capabilities: this.capabilitiesFlag,
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print }) => {
      if (flags.provider === "github") {
        // No secret to paste: only GitHub's answer proves the installation.
        await this.inProject(flags.project, async (projectId) => {
          const link = await this.github.getProjectGitHubAccountInstallLink({
            params: { projectId },
          });
          if (flags.output === "json") {
            this.render.json(print, link);
            return;
          }
          print(
            "Open this link to install the GitHub App; GitHub sends you back to Lore, which adds one account per installation you reach:",
          );
          print(link.url);
          if (link.authorizeUrl) {
            print("");
            print(
              "Already installed on the account or organization? Open instead:",
            );
            print(link.authorizeUrl);
          }
          print("");
          print(
            `The account is named after its GitHub owner, not "${args}". Lending it lends every repository of the installation.`,
          );
        });
        return;
      }
      const config: Record<string, string> = {};
      if (flags.provider === "gitlab") {
        if (flags["base-url"]) config.baseUrl = flags["base-url"];
        config.tokenScope = flags["token-scope"] ?? "project";
      }
      if (flags.provider === "cloudflare") {
        if (!flags["account-id"]) {
          throw new UsageError(
            "A Cloudflare account needs --account-id <id>, from its dashboard",
          );
        }
        config.accountId = flags["account-id"];
      }
      if (flags.kind) config.kind = flags.kind;
      await this.inProject(flags.project, async (projectId) => {
        const secret = await this.secrets.read("Token (hidden): ");
        const capabilities = AccountCommand.listOf(flags.capabilities);
        const created = await this.api.createAccount({
          params: { projectId },
          body: {
            name: args,
            provider: flags.provider,
            ...(capabilities ? { capabilities } : {}),
            ...(Object.keys(config).length ? { config } : {}),
            secret,
          },
        });
        this.render.written(
          print,
          flags.output,
          created,
          `Added the account ${created.name} (${AccountCommand.summary(created)})`,
        );
      });
    },
  });

  public readonly update = $command({
    name: "update",
    description:
      "Rename an account of this project, or change the capabilities it serves. Never its secret: that is lore account rotate",
    args: this.nameArg,
    flags: z.object({
      project: this.projectFlag,
      "new-name": z
        .text({ maxLength: 64, description: "Its new name" })
        .optional(),
      capabilities: this.capabilitiesFlag,
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print }) => {
      const capabilities = AccountCommand.listOf(flags.capabilities);
      if (!flags["new-name"] && !capabilities) {
        throw new UsageError(
          "Nothing to change: pass --new-name or --capabilities",
        );
      }
      await this.inProject(flags.project, async (projectId) => {
        const updated = await this.api.updateAccount({
          params: { projectId, account: args },
          body: {
            ...(flags["new-name"] ? { name: flags["new-name"] } : {}),
            ...(capabilities ? { capabilities } : {}),
          },
        });
        this.render.written(
          print,
          flags.output,
          updated,
          `Updated ${updated.name} (${AccountCommand.summary(updated)})`,
        );
      });
    },
  });

  public readonly rotate = $command({
    name: "rotate",
    description:
      "Replace an account's secret, then verify it. The new secret is read from stdin or typed at the terminal without echo, never from an argument",
    args: this.nameArg,
    flags: z.object({ project: this.projectFlag, ...LoreOutput.FLAGS }),
    handler: async ({ args, flags, print }) => {
      await this.inProject(flags.project, async (projectId) => {
        const secret = await this.secrets.read("New token (hidden): ");
        const updated = await this.api.rotateAccount({
          params: { projectId, account: args },
          body: { secret },
        });
        this.render.written(
          print,
          flags.output,
          updated,
          `Rotated ${updated.name} (${AccountCommand.summary(updated)})`,
        );
      });
    },
  });

  public readonly verify = $command({
    name: "verify",
    description:
      "Ask the provider whether an account still works, and record its status",
    args: this.nameArg,
    flags: z.object({ project: this.projectFlag, ...LoreOutput.FLAGS }),
    handler: async ({ args, flags, print }) => {
      await this.inProject(flags.project, async (projectId) => {
        const verified = await this.api.verifyAccount({
          params: { projectId, account: args },
        });
        this.render.written(
          print,
          flags.output,
          verified,
          `${verified.name}: ${verified.status}${verified.statusMessage ? `, ${verified.statusMessage}` : ""}`,
        );
      });
    },
  });

  public readonly default = $command({
    name: "default",
    description:
      "Make an account, own or lent, the project's default for one capability",
    args: this.nameArg,
    flags: z.object({
      project: this.projectFlag,
      capability: z.text({
        maxLength: 32,
        description: "agent or ingress (deploy takes no default)",
      }),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print }) => {
      await this.inProject(flags.project, async (projectId) => {
        const updated = await this.api.setDefaultAccount({
          params: { projectId, account: args },
          body: { capability: flags.capability },
        });
        this.render.written(
          print,
          flags.output,
          updated,
          `${updated.name} is the project's default for ${flags.capability}`,
        );
      });
    },
  });

  public readonly lend = $command({
    name: "lend",
    description:
      "Lend an account of this project to another one, for all its capabilities or only some",
    args: this.nameArg,
    flags: z.object({
      project: this.projectFlag,
      to: this.toFlag,
      capabilities: this.capabilitiesFlag,
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print }) => {
      await this.inProject(flags.project, async (projectId) => {
        const capabilities = AccountCommand.listOf(flags.capabilities);
        const updated = await this.api.lendAccount({
          params: { projectId, account: args },
          body: {
            projectId: await this.otherProject(flags.to),
            ...(capabilities ? { capabilities } : {}),
          },
        });
        this.render.written(
          print,
          flags.output,
          updated,
          `Lent ${updated.name} to ${flags.to}`,
        );
      });
    },
  });

  public readonly unlend = $command({
    name: "unlend",
    description:
      "End a loan of an account, from its home project or from the borrower",
    args: this.nameArg,
    flags: z.object({
      project: this.projectFlag,
      to: this.toFlag,
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print }) => {
      await this.inProject(flags.project, async (projectId) => {
        const answer = await this.api.unlendAccount({
          params: {
            projectId,
            account: args,
            borrowerId: await this.otherProject(flags.to),
          },
        });
        this.render.written(
          print,
          flags.output,
          answer,
          `${args} is no longer lent to ${flags.to}`,
        );
      });
    },
  });

  public readonly move = $command({
    name: "move",
    description:
      "Give an account of this project another home project; its secret, id and loans stay",
    args: this.nameArg,
    flags: z.object({
      project: this.projectFlag,
      to: this.toFlag,
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print }) => {
      await this.inProject(flags.project, async (projectId) => {
        const result = await this.api.moveAccount({
          params: { projectId, account: args },
          body: { projectId: await this.otherProject(flags.to) },
        });
        if (flags.output === "json") {
          this.render.json(print, result);
          return;
        }
        print(`Moved ${result.account.name} to ${flags.to}.`);
        if (result.wasDefaultFor.length) {
          print(
            `It was the default of ${result.from.slug ?? result.from.title} for ${result.wasDefaultFor.join(", ")}.`,
          );
        }
      });
    },
  });

  public readonly revoke = $command({
    name: "revoke",
    description:
      "Revoke an account: kept as a record, never usable again; what would use it fails",
    args: this.nameArg,
    flags: z.object({ project: this.projectFlag, ...LoreOutput.FLAGS }),
    handler: async ({ args, flags, print }) => {
      await this.inProject(flags.project, async (projectId) => {
        const updated = await this.api.revokeAccount({
          params: { projectId, account: args },
        });
        this.render.written(
          print,
          flags.output,
          updated,
          `Revoked ${updated.name}: revoke the token at its provider too`,
        );
      });
    },
  });

  public readonly delete = $command({
    name: "delete",
    description:
      "Delete an account of this project and its loans; refused while something uses it",
    args: this.nameArg,
    flags: z.object({ project: this.projectFlag, ...LoreOutput.FLAGS }),
    handler: async ({ args, flags, print }) => {
      await this.inProject(flags.project, async (projectId) => {
        const answer = await this.api.deleteAccount({
          params: { projectId, account: args },
        });
        this.render.written(print, flags.output, answer, `Deleted ${args}`);
      });
    },
  });

  public readonly account = $command({
    name: "account",
    description:
      "The project's accounts: the Cloudflare, Claude and Copilot credentials it deploys and runs agents with",
    children: [
      this.list,
      this.get,
      this.create,
      this.update,
      this.rotate,
      this.verify,
      this.default,
      this.lend,
      this.unlend,
      this.move,
      this.revoke,
      this.delete,
    ],
    handler: async ({ help }) => {
      help();
    },
  });
}
