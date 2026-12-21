import type { CodeRepositoryController } from "@lore/core/api";
import { $inject, z } from "alepha";
import { $command } from "alepha/command";
import { $client } from "alepha/server/links";

import { $projectFlag } from "../schemas/projectFlag.ts";
import { LoreClientService } from "../services/LoreClientService.ts";
import { LoreOutput } from "../services/LoreOutput.ts";
import { LoreProjectResolver } from "../services/LoreProjectResolver.ts";

/**
 * `lore repo` (#Q4972, epic #E208): a project's repository on any forge,
 * through a code account it holds. The `repo_*` MCP tools' twins. `lore
 * github` keeps GitHub's own install flow and the App's administration.
 */
export class RepoCommand {
  protected readonly client = $inject(LoreClientService);
  protected readonly render = $inject(LoreOutput);
  protected readonly projects = $inject(LoreProjectResolver);

  protected readonly api = $client<CodeRepositoryController>(
    this.client.scope(),
  );

  protected static readonly ACCOUNT_FLAG = {
    account: z
      .text({
        description:
          "The GitHub or GitLab code account, by name or id (lore account list shows them). Omit with --provider lore.",
      })
      .optional(),
    provider: z
      .enum(["github", "gitlab", "lore"])
      .describe(
        'Code forge provider: pass "lore" to inspect or connect the project\'s Lore-hosted repository without an account',
      )
      .optional(),
  };

  public readonly status = $command({
    name: "status",
    description:
      "The repository the project is connected to, on GitHub or GitLab",
    use: [$projectFlag()],
    flags: z.object({ ...LoreOutput.FLAGS }),
    handler: async ({ flags, print }) => {
      const { projectId } = await this.projects.named(flags.project);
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
      const providerLabel =
        connection.codeProvider === "gitlab"
          ? "GitLab"
          : connection.codeProvider === "lore"
            ? "Lore"
            : "GitHub";
      print(
        `Repository: ${connection.fullPath} on ${providerLabel} (${connection.url})`,
      );
      print(`Default branch: ${connection.defaultBranch}`);
      print(
        connection.connected
          ? `Connected ${connection.connectedAt}${connection.connectedBy?.name ? ` by ${connection.connectedBy.name}` : ""}`
          : `Disconnected ${connection.disconnectedAt ?? ""} (${connection.disconnectReason ?? "member"})`,
      );
    },
  });

  public readonly repositories = $command({
    name: "repositories",
    description:
      "The repositories a code account the project holds can push to (project:update)",
    use: [$projectFlag()],
    flags: z.object({
      ...RepoCommand.ACCOUNT_FLAG,
      search: z
        .text({ description: "Part of the repository's full path" })
        .optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ flags, print }) => {
      const { projectId } = await this.projects.named(flags.project);
      const repositories = await this.api.listCodeRepositories({
        params: { projectId },
        query: {
          ...(flags.account ? { account: flags.account } : {}),
          ...(flags.provider ? { provider: flags.provider } : {}),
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
    },
  });

  public readonly connect = $command({
    name: "connect",
    description:
      "Connect a repository through a GitHub or GitLab code account (project:update). Build connects the project's Lore repository on its own: --provider lore says so",
    use: [$projectFlag()],
    flags: z.object({
      ...RepoCommand.ACCOUNT_FLAG,
      repo: z
        .text({
          description:
            "The repository's full path (group/subgroup/project on GitLab) or numeric id (optional for --provider lore)",
        })
        .optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ flags, print }) => {
      const repo = flags.repo?.trim() || undefined;
      const id = repo && /^\d+$/.test(repo) ? Number(repo) : undefined;
      const { projectId } = await this.projects.named(flags.project);
      const result = await this.api.connectCodeRepository({
        params: { projectId },
        body: {
          ...(flags.account ? { account: flags.account } : {}),
          ...(flags.provider ? { provider: flags.provider } : {}),
          ...(id !== undefined
            ? { repositoryId: id }
            : repo
              ? { fullPath: repo }
              : {}),
        },
      });
      if (flags.output === "json") {
        this.render.json(print, result);
        return;
      }
      if (result.alreadyConnected) {
        print(
          `Already connected: ${result.connection.fullPath} is the project's Lore repository, which Build connects on its own`,
        );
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
    },
  });

  public readonly disconnect = $command({
    name: "disconnect",
    description:
      "Disconnect the project's repository, on GitHub or GitLab (project:update)",
    use: [$projectFlag()],
    flags: z.object({ ...LoreOutput.FLAGS }),
    handler: async ({ flags, print }) => {
      const { projectId } = await this.projects.named(flags.project);
      const status = await this.api.disconnectCodeRepository({
        params: { projectId },
      });
      if (flags.output === "json") {
        this.render.json(print, status);
        return;
      }
      print("Disconnected");
    },
  });

  public readonly moveToLore = $command({
    name: "move-to-lore",
    description:
      "Switch a project connected to GitHub or GitLab to its own Lore repository, once lore code import put the default branch there (project:update)",
    use: [$projectFlag()],
    flags: z.object({ ...LoreOutput.FLAGS }),
    handler: async ({ flags, print }) => {
      const { projectId } = await this.projects.named(flags.project);
      const result = await this.api.moveCodeRepositoryToLore({
        params: { projectId },
      });
      if (flags.output === "json") {
        this.render.json(print, result);
        return;
      }
      print(
        result.alreadyConnected
          ? `Already on Lore: ${result.connection.fullPath}`
          : `Moved to Lore: ${result.connection.fullPath}`,
      );
    },
  });

  public readonly repo = $command({
    name: "repo",
    description:
      "The project's repository: its Lore repository with Build on, or one on GitHub or GitLab through a code account",
    children: [
      this.status,
      this.repositories,
      this.connect,
      this.disconnect,
      this.moveToLore,
    ],
    handler: async ({ help }) => {
      help();
    },
  });
}
