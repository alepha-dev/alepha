import type { CodeRepositoryController } from "@lore/core/api";
import { $inject, z } from "alepha";
import { $command } from "alepha/command";
import { $client } from "alepha/server/links";

import { LoreClientService } from "../services/LoreClientService.ts";
import { LoreOutput } from "../services/LoreOutput.ts";
import { LoreProjectResolver } from "../services/LoreProjectResolver.ts";
import {
  type LoreRefusalContext,
  LoreRefusals,
} from "../services/LoreRefusals.ts";

/**
 * `lore repo` (#Q4972, epic #E208): a project's repository on any forge,
 * through a code account it holds. The `repo_*` MCP tools' twins. `lore
 * github` keeps GitHub's own install flow and the App's administration.
 */
export class RepoCommand {
  protected readonly client = $inject(LoreClientService);
  protected readonly refusals = $inject(LoreRefusals);
  protected readonly render = $inject(LoreOutput);
  protected readonly projects = $inject(LoreProjectResolver);

  protected readonly api = $client<CodeRepositoryController>(
    this.client.scope(),
  );

  protected static readonly PROJECT_FLAG = {
    project: z
      .text({
        aliases: ["p"],
        description: "The project, by slug or id. Defaults to LORE_PROJECT.",
      })
      .optional(),
  };

  protected static readonly ACCOUNT_FLAG = {
    account: z.text({
      description:
        "The GitHub or GitLab code account, by name or id (lore account list shows them)",
    }),
  };

  public readonly status = $command({
    name: "status",
    description:
      "The repository the project is connected to, on GitHub or GitLab",
    flags: z.object({ ...RepoCommand.PROJECT_FLAG, ...LoreOutput.FLAGS }),
    handler: async ({ flags, print }) => {
      const context: LoreRefusalContext = {};
      await this.refusals.guard(context, async () => {
        const { projectId } = await this.projects.named(flags.project, context);
        const status = await this.api.getCodeRepository({
          params: { projectId },
        });
        if (flags.output === "json") {
          this.render.json(print, status);
          return;
        }
        const connection = status.connection;
        if (!connection) {
          print("Not connected.");
          return;
        }
        print(
          `Repository: ${connection.fullPath} on ${connection.codeProvider === "gitlab" ? "GitLab" : "GitHub"} (${connection.url})`,
        );
        print(`Default branch: ${connection.defaultBranch}`);
        print(
          connection.connected
            ? `Connected ${connection.connectedAt}${connection.connectedBy?.name ? ` by ${connection.connectedBy.name}` : ""}`
            : `Disconnected ${connection.disconnectedAt ?? ""} (${connection.disconnectReason ?? "member"})`,
        );
      });
    },
  });

  public readonly repositories = $command({
    name: "repositories",
    description:
      "The repositories a code account the project holds can push to (project:update)",
    flags: z.object({
      ...RepoCommand.PROJECT_FLAG,
      ...RepoCommand.ACCOUNT_FLAG,
      search: z
        .text({ description: "Part of the repository's full path" })
        .optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ flags, print }) => {
      const context: LoreRefusalContext = {};
      await this.refusals.guard(context, async () => {
        const { projectId } = await this.projects.named(flags.project, context);
        const repositories = await this.api.listCodeRepositories({
          params: { projectId },
          query: {
            account: flags.account,
            ...(flags.search ? { search: flags.search } : {}),
          },
        });
        if (flags.output === "json") {
          this.render.json(print, { repositories });
          return;
        }
        if (repositories.length === 0) {
          print("No repository this account can push to.");
          return;
        }
        for (const repo of repositories) {
          print(`${repo.fullPath}  (id ${repo.id}, ${repo.defaultBranch})`);
        }
      });
    },
  });

  public readonly connect = $command({
    name: "connect",
    description:
      "Connect a repository through a GitHub or GitLab code account the project holds, its own or lent (project:update)",
    flags: z.object({
      ...RepoCommand.PROJECT_FLAG,
      ...RepoCommand.ACCOUNT_FLAG,
      repo: z.text({
        description:
          "The repository's full path (group/subgroup/project on GitLab) or numeric id",
      }),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ flags, print }) => {
      const repo = flags.repo.trim();
      const id = /^\d+$/.test(repo) ? Number(repo) : undefined;
      const context: LoreRefusalContext = {};
      await this.refusals.guard(context, async () => {
        const { projectId } = await this.projects.named(flags.project, context);
        const result = await this.api.connectCodeRepository({
          params: { projectId },
          body: {
            account: flags.account,
            ...(id !== undefined ? { repositoryId: id } : { fullPath: repo }),
          },
        });
        if (flags.output === "json") {
          this.render.json(print, result);
          return;
        }
        print(`Connected ${result.connection.fullPath}`);
        const webhook = result.webhook;
        if (webhook && !webhook.installed) {
          print("");
          print(
            "The account's token may not write webhooks. Add this one in the project's Settings > Webhooks, with push and merge request events:",
          );
          print(`URL: ${webhook.url}`);
          print(`Secret token: ${webhook.secret ?? ""}`);
          print("The secret is shown this once: Lore keeps only its hash.");
        }
      });
    },
  });

  public readonly disconnect = $command({
    name: "disconnect",
    description:
      "Disconnect the project's repository, on GitHub or GitLab (project:update)",
    flags: z.object({ ...RepoCommand.PROJECT_FLAG, ...LoreOutput.FLAGS }),
    handler: async ({ flags, print }) => {
      const context: LoreRefusalContext = {};
      await this.refusals.guard(context, async () => {
        const { projectId } = await this.projects.named(flags.project, context);
        const status = await this.api.disconnectCodeRepository({
          params: { projectId },
        });
        if (flags.output === "json") {
          this.render.json(print, status);
          return;
        }
        print("Disconnected");
      });
    },
  });

  public readonly repo = $command({
    name: "repo",
    description:
      "The repository a project connects through a GitHub or GitLab code account",
    children: [this.status, this.repositories, this.connect, this.disconnect],
    handler: async ({ help }) => {
      help();
    },
  });
}
