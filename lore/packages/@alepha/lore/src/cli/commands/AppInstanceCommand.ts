import type {
  AccountController,
  ProjectHostController,
  ProjectMachineController,
} from "@lore/core/api";
import type { AppController } from "@lore/ship/api";
import { $inject, z } from "alepha";
import { $command, UsageError } from "alepha/command";
import { $client } from "alepha/server/links";

import { LoreHostChoice } from "../../client/services/LoreHostChoice.ts";
import { LoreClientService } from "../services/LoreClientService.ts";
import { LoreOutput } from "../services/LoreOutput.ts";
import { LoreProjectResolver } from "../services/LoreProjectResolver.ts";
import {
  type LoreRefusalContext,
  LoreRefusals,
} from "../services/LoreRefusals.ts";

/**
 * `lore apps instance list | get | create | update | delete`: the deployed
 * copies a project tracks.
 *
 * ```bash
 * lore apps instance list -p alepha
 * lore apps instance create --app acme --env staging -p alepha
 * lore apps instance update --app acme --env staging --url https://acme.dev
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
  protected readonly refusals = $inject(LoreRefusals);
  protected readonly render = $inject(LoreOutput);

  /**
   * ⚠️ Declared after `client`: a field initializer reading a field declared
   * below it sees `undefined`.
   */
  protected readonly appApi = $client<AppController>(this.client.scope());
  protected readonly hostApi = $client<ProjectHostController>(
    this.client.scope(),
  );
  protected readonly accountApi = $client<AccountController>(
    this.client.scope(),
  );
  protected readonly machineApi = $client<ProjectMachineController>(
    this.client.scope(),
  );

  /**
   * `--host <slug>` on create and update (#Q3140): a host named the way
   * every other command names one, resolved among the hosts lent to the
   * project (the list `lore host list` prints), so an unknown slug names
   * the ones that are.
   */
  protected static readonly HOST_FLAG = {
    host: z
      .text({
        description:
          "Deploy to this host, by slug, among those lent to the project (lore host list).",
      })
      .optional(),
  };

  protected static readonly PROJECT_FLAG = {
    project: z
      .text({
        aliases: ["p"],
        description: "The project, by slug or id. Defaults to LORE_PROJECT.",
      })
      .optional(),
  };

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
    flags: z.object({
      ...AppInstanceCommand.PROJECT_FLAG,
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ flags, print }) => {
      const context: LoreRefusalContext = {};
      await this.refusals.guard(context, async () => {
        const { projectId } = await this.projects.named(flags.project, context);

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
              instance.hostId ? "host" : undefined,
              instance.accountId ? "account" : undefined,
              instance.machineId ? "machine" : undefined,
            ],
          })),
          undefined,
          "This project tracks no deployed copy yet.",
        );
      });
    },
  });

  public readonly get = $command({
    name: "get",
    description: "One deployed copy, with what it has unlocked",
    flags: z.object({
      ...AppInstanceCommand.PROJECT_FLAG,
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
      const context: LoreRefusalContext = {};
      await this.refusals.guard(context, async () => {
        const { projectId } = await this.projects.named(flags.project, context);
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
            ["Host", instance.hostId],
            ["Account", instance.accountId],
            ["Machine", instance.machineId],
            ["Persona sign-in", instance.personaMode],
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
      });
    },
  });

  public readonly create = $command({
    name: "create",
    description:
      "Track a deployed copy. Nothing is minted: lore sigil create adds its key",
    flags: z.object({
      ...AppInstanceCommand.PROJECT_FLAG,
      ...AppInstanceCommand.PAIR_FLAGS,
      url: z
        .text({ description: "Where this copy lives, if already known." })
        .optional(),
      ephemeral: z
        .boolean()
        .describe("A short-lived copy, such as a pull request's preview.")
        .optional(),
      ...AppInstanceCommand.HOST_FLAG,
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ flags, print }) => {
      const context: LoreRefusalContext = {};
      await this.refusals.guard(context, async () => {
        const { projectId } = await this.projects.named(flags.project, context);
        // Resolved before anything is created, so an unknown slug leaves no
        // copy behind.
        const hostId =
          flags.host === undefined
            ? undefined
            : await this.hostIdOf(
                projectId,
                flags.host,
                `${flags.app}/${flags.env}`,
              );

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

        // The create body takes no host, so it is set the way the Apps
        // page sets it: the update that follows, in the same command.
        const created =
          hostId === undefined
            ? made
            : await this.appApi.updateApp({
                params: { projectId, app: made.app, env: made.env },
                body: { hostId },
              });

        this.render.written(
          print,
          flags.output,
          created,
          `Created ${created.app}/${created.env}${flags.host ? ` on ${flags.host}` : ""}`,
        );
      });
    },
  });

  public readonly update = $command({
    name: "update",
    description:
      "Rename either half, pin the address, or point the copy at a host",
    flags: z.object({
      ...AppInstanceCommand.PROJECT_FLAG,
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
      "host-id": z
        .text({
          description:
            "Deploy to this host, by id, one lent to the project. 0 clears it. --host names it by slug.",
        })
        .optional(),
      ...AppInstanceCommand.HOST_FLAG,
      account: z
        .text({
          description:
            "Deploy through this account instead of a host: a Cloudflare account serving deploy in the project, by name or id (lore account list). 0 clears it.",
        })
        .optional(),
      machine: z
        .text({
          description:
            "Deploy to this machine instead of a host or an account: one lent to the project, by slug or id (lore machine list). 0 clears it.",
        })
        .optional(),
      "persona-mode": z
        .enum(["off", "agents", "public"])
        .describe(
          "Who may sign in as this copy's personas: off, agents (Lore's tickets only) or public (cards on the login page too). Lore redeploys the copy on its own about a minute later.",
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
            "With --site-gate on: the password, at least 12 characters. Omit it and Lore generates one, printed once.",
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
      const context: LoreRefusalContext = {};
      await this.refusals.guard(context, async () => {
        if (flags.host !== undefined && flags["host-id"] !== undefined) {
          throw new UsageError(
            "Pass --host (a slug) or --host-id (an id), not both.",
          );
        }
        if (
          flags.account !== undefined &&
          flags.account !== "0" &&
          (flags.host !== undefined ||
            (flags["host-id"] !== undefined && flags["host-id"] !== "0"))
        ) {
          throw new UsageError(
            "A copy deploys to a host or to an account: pass --account or --host, not both.",
          );
        }
        const targets = [
          flags.host !== undefined ||
            (flags["host-id"] !== undefined && flags["host-id"] !== "0"),
          flags.account !== undefined && flags.account !== "0",
          flags.machine !== undefined && flags.machine !== "0",
        ].filter(Boolean).length;
        if (targets > 1) {
          throw new UsageError(
            "A copy deploys to one host, account or machine: pass only one of --host, --account and --machine.",
          );
        }
        const { projectId } = await this.projects.named(flags.project, context);
        const machine =
          flags.machine === undefined || flags.machine === "0"
            ? flags.machine
            : await this.machineIdOf(projectId, flags.machine);
        const account =
          flags.account === undefined || flags.account === "0"
            ? flags.account
            : await this.accountIdOf(projectId, flags.account);
        const host =
          flags.host === undefined
            ? flags["host-id"]
            : await this.hostIdOf(
                projectId,
                flags.host,
                `${flags.app}/${flags.env}`,
              );
        const body = {
          ...(flags["new-app"] === undefined ? {} : { app: flags["new-app"] }),
          ...(flags["new-env"] === undefined ? {} : { env: flags["new-env"] }),
          ...(flags.url === undefined ? {} : { url: flags.url }),
          ...(host === undefined ? {} : { hostId: host === "0" ? null : host }),
          ...(account === undefined
            ? {}
            : { accountId: account === "0" ? null : account }),
          ...(machine === undefined
            ? {}
            : { machineId: machine === "0" ? null : machine }),
          ...(flags["persona-mode"] === undefined
            ? {}
            : { personaMode: flags["persona-mode"] }),
        };
        const changed = [
          ...Object.keys(body),
          ...(flags["site-gate"] ? ["siteGate"] : []),
        ];
        if (changed.length === 0) {
          throw new UsageError(
            "Nothing to update: pass at least one of --new-app, --new-env, --url, --host, --host-id, --account, --machine, --persona-mode or --site-gate.",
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
      });
    },
  });

  public readonly delete = $command({
    name: "delete",
    description:
      "Forget a deployed copy, its sigil and everything it reported. It undeploys nothing: run `lore apps destroy` first",
    flags: z.object({
      ...AppInstanceCommand.PROJECT_FLAG,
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
      const context: LoreRefusalContext = {};
      await this.refusals.guard(context, async () => {
        const pair = `${flags.app}/${flags.env}`;
        if (!flags.yes) {
          throw new UsageError(
            `Nothing deleted: ${pair}, its sigil and everything it reported would go for good. Pass --yes to delete them.`,
          );
        }

        const { projectId } = await this.projects.named(flags.project, context);

        const result = await this.appApi.deleteApp({
          params: { projectId, app: flags.app, env: flags.env },
          // Never `forget`: a copy's resources are destroyed first, the rule
          // `app_instance_delete` follows.
          body: {},
        });

        this.render.written(print, flags.output, result, `Deleted ${pair}`);
      });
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

  /**
   * The id of the host `slug` names among those lent to the project,
   * through the one rule every creator of a copy shares.
   */
  protected async hostIdOf(
    projectId: number,
    slug: string,
    copy: string,
  ): Promise<string> {
    const { items } = await this.hostApi.listProjectHosts({
      params: { projectId },
    });
    return LoreHostChoice.pick(items, slug, copy).id;
  }
}
