import type {
  AccountController,
  ProjectMachineController,
} from "@lore/core/api";
import type { AppController } from "@lore/ship/api";
import { $inject, z } from "alepha";
import { $command, UsageError } from "alepha/command";
import { $client } from "alepha/server/links";

import { $projectFlag } from "../schemas/projectFlag.ts";
import { LoreClientService } from "../services/LoreClientService.ts";
import { LoreOutput } from "../services/LoreOutput.ts";
import { LoreProjectResolver } from "../services/LoreProjectResolver.ts";

/**
 * `lore apps instance list | get | create | update | delete`: the deployed
 * copies a project tracks.
 *
 * ```bash
 * lore apps instance list -p alepha
 * lore apps instance create --app acme --env staging -p alepha
 * lore apps instance update --app acme --env staging --url https://acme.dev
 * lore apps instance update --app acme --env staging --follow-tag latest
 * ```
 *
 * An instance is the pair `(app, env)`, and both are always named: a guessed
 * environment on a write is how `acem` gets a second copy, the reason
 * `lore apps destroy` refuses to guess too.
 *
 * Named from the MCP tools by the one rule, with `app` read as `apps`, the
 * subject that already exists: `app_instance_list` is `lore apps instance list`.
 *
 * ⚠️ `delete` undeploys nothing, and takes the copy's sigil and everything it
 * reported with it. Lore refuses it while the copy still holds resources it
 * created or still runs on its Bay (#Q3153): `lore apps destroy` comes first. So it needs `--yes`, a flag and never a prompt: an agent's
 * shell has nothing to answer with.
 *
 * ⚠️ Never re-exported from `index.ts`: the controller types come from the
 * private `lore` workspace.
 */
export class AppInstanceCommand {
  protected readonly client = $inject(LoreClientService);
  protected readonly projects = $inject(LoreProjectResolver);
  protected readonly render = $inject(LoreOutput);

  /**
   * ⚠️ Declared after `client`: a field initializer reading a field declared
   * below it sees `undefined`.
   */
  protected readonly appApi = $client<AppController>(this.client.scope());
  protected readonly accountApi = $client<AccountController>(
    this.client.scope(),
  );
  protected readonly machineApi = $client<ProjectMachineController>(
    this.client.scope(),
  );

  protected static readonly PAIR_FLAGS = {
    app: z.text({ description: "Which app, such as acme." }),
    env: z.text({
      aliases: ["e"],
      description:
        "Which copy of it, such as production. Required: it is never guessed.",
    }),
  };

  public readonly list = $command({
    name: "list",
    description: "Every deployed copy this project tracks, one per (app, env)",
    use: [$projectFlag()],
    flags: z.object({
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ flags, print }) => {
      const { projectId } = await this.projects.named(flags.project);

      const result = await this.appApi.listApps({ params: { projectId } });

      if (flags.output === "json") {
        this.render.json(print, result);
        return;
      }

      this.render.list(
        print,
        result.items.map((instance) => ({
          handle: `${instance.app}/${instance.env}`,
          title: instance.url ?? "",
          fields: [
            instance.sigilId ? "sigil" : undefined,
            instance.accountId ? "account" : undefined,
            instance.machineId ? "machine" : undefined,
          ],
        })),
        undefined,
        "This project tracks no deployed copy yet.",
      );
    },
  });

  public readonly get = $command({
    name: "get",
    description: "One deployed copy, with what it has unlocked",
    use: [$projectFlag()],
    flags: z.object({
      ...AppInstanceCommand.PAIR_FLAGS,
      "reveal-site-gate": z
        .boolean()
        .describe(
          "Also print the copy's site gate credential, when it is protected: what a script sends as x-site-gate: <username>:<password>. Needs app:manage.",
        )
        .optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ flags, print }) => {
      const { projectId } = await this.projects.named(flags.project);
      const pair = { projectId, app: flags.app, env: flags.env };

      const instance = await this.appApi.getApp({ params: pair });
      const gate = flags["reveal-site-gate"]
        ? await this.appApi.getAppProtection({ params: pair })
        : undefined;
      const siteGateCredential =
        gate?.protected && gate.password
          ? { username: gate.username ?? "", password: gate.password }
          : undefined;

      if (flags.output === "json") {
        this.render.json(
          print,
          siteGateCredential ? { ...instance, siteGateCredential } : instance,
        );
        return;
      }

      this.render.entity(print, {
        fields: [
          ["Instance", `${instance.app}/${instance.env}`],
          ["Id", instance.id],
          ["Url", instance.url],
          ["Sigil", instance.sigilId],
          ["Account", instance.accountId],
          ["Machine", instance.machineId],
          ["Persona sign-in", instance.personaMode],
          ["Follows tag", instance.followTag],
          [
            "Follow deploy",
            instance.followError
              ? `blocked: ${instance.followError}`
              : instance.followDueAt
                ? "owed, waiting"
                : undefined,
          ],
          [
            "Protected",
            instance.siteGate
              ? (instance.siteGate.username ?? "yes")
              : undefined,
          ],
          [
            "Site gate",
            siteGateCredential
              ? `${siteGateCredential.username}:${siteGateCredential.password}`
              : undefined,
          ],
        ],
      });
    },
  });

  public readonly create = $command({
    name: "create",
    description:
      "Track a deployed copy. Nothing is minted: lore sigil create adds its key",
    use: [$projectFlag()],
    flags: z.object({
      ...AppInstanceCommand.PAIR_FLAGS,
      url: z
        .text({ description: "Where this copy lives, if already known." })
        .optional(),
      ephemeral: z
        .boolean()
        .describe("A short-lived copy, such as a pull request's preview.")
        .optional(),
      machine: z
        .text({
          description:
            "Deploy to this machine, by slug or id, one lent to the project (lore machine list).",
        })
        .optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ flags, print }) => {
      const { projectId } = await this.projects.named(flags.project);
      // Resolved before anything is created, so an unknown slug leaves no
      // copy behind.
      const machineId =
        flags.machine === undefined
          ? undefined
          : await this.machineIdOf(projectId, flags.machine);

      const made = await this.appApi.createApp({
        params: { projectId },
        body: {
          app: flags.app,
          env: flags.env,
          ...(flags.url === undefined ? {} : { url: flags.url }),
          ...(flags.ephemeral === undefined
            ? {}
            : { ephemeral: flags.ephemeral }),
        },
      });

      // The create body takes no target, so it is set the way the Apps
      // page sets it: the update that follows, in the same command.
      const created =
        machineId === undefined
          ? made
          : await this.appApi.updateApp({
              params: { projectId, app: made.app, env: made.env },
              body: { machineId },
            });

      this.render.written(
        print,
        flags.output,
        created,
        `Created ${created.app}/${created.env}${flags.machine ? ` on ${flags.machine}` : ""}`,
      );
    },
  });

  public readonly update = $command({
    name: "update",
    description:
      "Rename either half, pin the address, point the copy at a machine, or make it follow a tag",
    use: [$projectFlag()],
    flags: z.object({
      ...AppInstanceCommand.PAIR_FLAGS,
      "new-app": z
        .text({
          description:
            "Rename the app half. Both names are the URL, so the page moves; the deployed key does not change.",
        })
        .optional(),
      "new-env": z.text({ description: "Rename the env half." }).optional(),
      url: z
        .text({ description: "Pin the address. An empty string clears it." })
        .optional(),
      account: z
        .text({
          description:
            "Deploy through this account instead of a machine: a Cloudflare account serving deploy in the project, by name or id (lore account list). 0 clears it.",
        })
        .optional(),
      machine: z
        .text({
          description:
            "Deploy to this machine instead of an account: one lent to the project, by slug or id (lore machine list). 0 clears it.",
        })
        .optional(),
      "persona-mode": z
        .enum(["off", "agents"])
        .describe(
          "Who may sign in as this copy's personas: off, or agents (Lore's tickets: Open as, agents, the Playwright fixture). Lore redeploys the copy on its own about a minute later.",
        )
        .optional(),
      "site-gate": z
        .enum(["on", "off"])
        .describe(
          "Protect the app: on puts the whole copy behind HTTP basic auth, off removes it. Lore redeploys the copy on its own about a minute later (a copy never deployed yet gets it with its first deploy).",
        )
        .optional(),
      "site-gate-username": z
        .text({
          description:
            "With --site-gate on: the username, the project slug by default.",
        })
        .optional(),
      "site-gate-password": z
        .text({
          description:
            "With --site-gate on: the password, at least 10 characters. Omit it and Lore generates one, printed once.",
        })
        .optional(),
      "follow-tag": z
        .text({
          description:
            "Follow this tag, e.g. latest: every new build of the app pushed under it is deployed to this copy about a minute later, as the member who pushed it (who needs deploy:manage). An empty string stops following, and drops a deploy still owed.",
        })
        .optional(),
      "confirm-production": z
        .boolean()
        .describe(
          "Confirm a persona mode other than off on an env named production.",
        )
        .optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ flags, print }) => {
      if (
        flags.account !== undefined &&
        flags.account !== "0" &&
        flags.machine !== undefined &&
        flags.machine !== "0"
      ) {
        throw new UsageError(
          "A copy deploys to a machine or to an account: pass --account or --machine, not both.",
        );
      }
      const { projectId } = await this.projects.named(flags.project);
      const machine =
        flags.machine === undefined || flags.machine === "0"
          ? flags.machine
          : await this.machineIdOf(projectId, flags.machine);
      const account =
        flags.account === undefined || flags.account === "0"
          ? flags.account
          : await this.accountIdOf(projectId, flags.account);
      const body = {
        ...(flags["new-app"] === undefined ? {} : { app: flags["new-app"] }),
        ...(flags["new-env"] === undefined ? {} : { env: flags["new-env"] }),
        ...(flags.url === undefined ? {} : { url: flags.url }),
        ...(account === undefined
          ? {}
          : { accountId: account === "0" ? null : account }),
        ...(machine === undefined
          ? {}
          : { machineId: machine === "0" ? null : machine }),
        ...(flags["persona-mode"] === undefined
          ? {}
          : { personaMode: flags["persona-mode"] }),
        ...(flags["follow-tag"] === undefined
          ? {}
          : { followTag: flags["follow-tag"].trim() || null }),
      };
      const changed = [
        ...Object.keys(body),
        ...(flags["site-gate"] ? ["siteGate"] : []),
      ];
      if (changed.length === 0) {
        throw new UsageError(
          "Nothing to update: pass at least one of --new-app, --new-env, --url, --account, --machine, --persona-mode, --follow-tag or --site-gate.",
        );
      }

      // The other changes first: one refused leaves the gate as it was,
      // rather than on with a generated password nobody was shown.
      let updated = await this.appApi.updateApp({
        params: { projectId, app: flags.app, env: flags.env },
        body: {
          ...body,
          ...(flags["confirm-production"] ? { confirmProduction: true } : {}),
        },
      });
      const pair = { projectId, app: updated.app, env: updated.env };
      let credential: { username: string; password: string } | undefined;
      if (flags["site-gate"] === "on") {
        const made = await this.appApi.protectApp({
          params: pair,
          body: {
            ...(flags["site-gate-username"] === undefined
              ? {}
              : { username: flags["site-gate-username"] }),
            ...(flags["site-gate-password"] === undefined
              ? {}
              : { password: flags["site-gate-password"] }),
          },
        });
        credential = { username: made.username, password: made.password };
      } else if (flags["site-gate"] === "off") {
        await this.appApi.unprotectApp({ params: pair });
      }
      if (flags["site-gate"]) {
        updated = await this.appApi.getApp({ params: pair });
      }

      this.render.written(
        print,
        flags.output,
        credential ? { ...updated, siteGateCredential: credential } : updated,
        `Updated ${updated.app}/${updated.env}: ${changed.join(", ")}${
          credential
            ? `. Site gate: ${credential.username}:${credential.password} (Lore redeploys the copy in about a minute, or with its first deploy)`
            : ""
        }`,
      );
    },
  });

  public readonly delete = $command({
    name: "delete",
    description:
      "Forget a deployed copy, its sigil and everything it reported. It undeploys nothing: run `lore apps destroy` first",
    use: [$projectFlag()],
    flags: z.object({
      ...AppInstanceCommand.PAIR_FLAGS,
      yes: z
        .boolean()
        .describe(
          "Required: this deletes the copy's sigil and its analytics, and cannot be undone.",
        )
        .optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ flags, print }) => {
      const pair = `${flags.app}/${flags.env}`;
      if (!flags.yes) {
        throw new UsageError(
          `Nothing deleted: ${pair}, its sigil and everything it reported would go for good. Pass --yes to delete them.`,
        );
      }

      const { projectId } = await this.projects.named(flags.project);

      const result = await this.appApi.deleteApp({
        params: { projectId, app: flags.app, env: flags.env },
        // Never `forget`: a copy's resources are destroyed first, the rule
        // `app_instance_delete` follows.
        body: {},
      });

      this.render.written(print, flags.output, result, `Deleted ${pair}`);
    },
  });

  /**
   * `lore apps move`: the whole app, so beside `instance` and not under it.
   */
  public readonly move = $command({
    name: "move",
    description:
      "Give an app and all its copies to another project; nothing is redeployed",
    args: z.text({ title: "app", description: "Which app, such as acme." }),
    use: [$projectFlag()],
    flags: z.object({
      to: z.text({
        description: "The project that gets it, by slug or id.",
      }),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print }) => {
      const { projectId } = await this.projects.named(flags.project);
      const result = await this.appApi.moveApp({
        params: { projectId, app: args },
        body: { projectId: await this.projects.resolve(flags.to) },
      });
      this.render.written(
        print,
        flags.output,
        result,
        `Moved ${result.app} (${result.envs.join(", ")}) to ${flags.to}: ${result.artifacts} builds and ${result.errors} errors with it. Point its CI at that project before its next deploy.`,
      );
    },
  });

  /**
   * A child of `lore apps`, which declares it among its own.
   */
  public readonly instance = $command({
    name: "instance",
    description:
      "The deployed copies this project tracks: list, read, create, update and delete them",
    children: [this.list, this.get, this.create, this.update, this.delete],
    handler: async ({ help }) => {
      help();
    },
  });

  /**
   * The id of the account `ref` names (its name or id) among those serving
   * `deploy` in the project, or a refusal naming the ones that do.
   */
  protected async accountIdOf(projectId: number, ref: string): Promise<string> {
    const { items } = await this.accountApi.listAccounts({
      params: { projectId },
      query: { capability: "deploy" },
    });
    const found = items.find((it) => it.id === ref || it.name === ref);
    if (found) {
      return found.id;
    }
    throw new UsageError(
      items.length
        ? `No account '${ref}' serves deploy in this project. It has: ${items.map((it) => it.name).join(", ")}.`
        : `No account serves deploy in this project. Add one with lore account create.`,
    );
  }

  /**
   * The id of the machine `ref` names (its slug or id) among those lent to
   * the project, or a refusal naming the ones that are.
   */
  protected async machineIdOf(projectId: number, ref: string): Promise<string> {
    const { items } = await this.machineApi.listMachines({
      params: { projectId },
    });
    const found = items.find((it) => it.id === ref || it.slug === ref);
    if (found) {
      return found.id;
    }
    throw new UsageError(
      items.length
        ? `No machine '${ref}' is lent to this project. It has: ${items.map((it) => it.slug).join(", ")}.`
        : "No machine is lent to this project. Enrol one with lore machine create.",
    );
  }
}
