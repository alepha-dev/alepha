import { AccountService } from "@lore/core/api";
import {
  acceptedRuntimes,
  type Account,
  type Machine,
} from "@lore/core/schemas";
import { $inject } from "alepha";
import { BadRequestError } from "alepha/server";

import type { AppInstance } from "../entities/appInstances.ts";
import { StackMachines } from "./StackMachines.ts";

/**
 * Where a copy deploys (#Q4959, epic #E206): a machine running Bay, or an
 * account serving `deploy` (a Cloudflare account). `slug` names it in a
 * sentence, `type` says what runs there, and `cloudflareAccountId` is the
 * Cloudflare account a Workers deploy writes into. The credential is opened
 * by {@link DeployGate.cloudflareCredential}, never read off the target.
 */
export type DeployTarget =
  | {
      kind: "account";
      id: string;
      slug: string;
      type: "cloudflare";
      cloudflareAccountId: string;
      account: Account;
    }
  | {
      /**
       * A machine running Bay (#Q5091): it pulls a `deploy` command from its
       * queue (`MachineCommandService`) and runs what a Bay runs.
       */
      kind: "machine";
      id: string;
      slug: string;
      type: "bay";
      cloudflareAccountId?: undefined;
      machine: Machine;
    };

/**
 * Everything that has to be true before a deploy has a single side effect.
 *
 * ## ⚠️ Nothing on the wire names a target, and that is structural
 *
 * The machine or the account is read from the `app_instances` row and from
 * nowhere else. An endpoint, an MCP tool or a CLI flag that accepts one from
 * a client is the bug however carefully it validates: a project owner would
 * type somebody else's and their deploy would land in that person's account
 * or machine.
 *
 * ## The caller half is one `$ownsProject` call, not a check in here
 *
 * ```ts
 * $ownsProject({ param: "projectId", owner: true, capability: { key: "ship", option: "deploy" } })
 * ```
 *
 * ⚠️ The capability is a WRITE gate. Reading past `deployments` rows must not
 * take it, or a project that turns `deploy` off gets errors where it meant to
 * get an empty tab.
 *
 * ⚠️ **`NamingService` derives every resource as `<project>-<env>`**, so a
 * deploy that passes here resolves the LIVE D1, the live R2 and the live
 * Worker of that name. There is no sandbox between a valid caller and
 * production, which is why every clause refuses rather than warns.
 */
export class DeployGate {
  protected readonly accounts = $inject(AccountService);
  protected readonly onMachines = $inject(StackMachines);

  /**
   * Where this instance may deploy, or a refusal saying why not.
   *
   * ⚠️ Returns the target rather than a boolean, so a caller cannot pass the
   * gate and then resolve it a second way. One read, one answer.
   */
  public async assert(instance: AppInstance): Promise<DeployTarget> {
    if (instance.machineId) {
      return this.machineTarget(
        await this.onMachines.machineFor(
          instance.projectId,
          instance.machineId,
          `${instance.app}/${instance.env}`,
          { deploy: true },
        ),
      );
    }
    if (instance.accountId) {
      return this.assertAccount(instance, instance.accountId);
    }
    throw new BadRequestError(
      `${instance.app}/${instance.env} has no machine or account, so there is nowhere to deploy it. Choose one on its Settings tab.`,
    );
  }

  /**
   * The Cloudflare token and account id a Workers deploy, rollback or
   * teardown writes with, opened at the last moment and never before the
   * gate passed. Refused for a target with none.
   */
  public async cloudflareCredential(
    target: DeployTarget,
  ): Promise<{ apiToken: string; accountId: string }> {
    if (target.kind === "machine") {
      throw new BadRequestError(
        `The machine '${target.slug}' runs apps itself: it holds no Cloudflare account to deploy with.`,
      );
    }
    const apiToken = await this.accounts.secretOf(target.account);
    if (!apiToken) {
      throw new BadRequestError(
        `The account '${target.slug}' holds no token to deploy with.`,
      );
    }
    await this.accounts.touch(target.account.id);
    return { apiToken, accountId: target.cloudflareAccountId };
  }

  /**
   * A machine as a deploy target (#Q5091): lent to the copy's project and
   * running apps, which `StackMachines.machineFor` proved.
   */
  public machineTarget(machine: Machine): DeployTarget {
    return {
      kind: "machine",
      id: machine.id,
      slug: machine.slug,
      type: "bay",
      machine,
    };
  }

  /**
   * The account arm: held by the copy's project, serving `deploy` there,
   * neither revoked nor expired (`AccountService.refusalFor`), a Cloudflare
   * account, and not refused by its last verification.
   */
  protected async assertAccount(
    instance: AppInstance,
    accountId: string,
  ): Promise<DeployTarget> {
    const refusal = await this.accounts.refusalFor(
      instance.projectId,
      { id: accountId },
      "deploy",
    );
    if (refusal) {
      throw new BadRequestError(
        `${instance.app}/${instance.env} cannot deploy: ${refusal}`,
      );
    }
    const account = await this.accounts.get(accountId);
    if (account.provider !== "cloudflare") {
      throw new BadRequestError(
        `The account '${account.name}' is not a Cloudflare account, so it cannot run a Workers deploy.`,
      );
    }
    if (this.accounts.statusOf(account) === "invalid") {
      throw new BadRequestError(
        `The account '${account.name}' does not have a usable Cloudflare token${account.statusMessage ? `: ${account.statusMessage}` : ""}. Somebody with account:manage in its home project can verify or rotate it in Settings > Accounts.`,
      );
    }
    const cloudflareAccountId =
      typeof account.config.accountId === "string"
        ? account.config.accountId
        : "";
    if (!cloudflareAccountId) {
      throw new BadRequestError(
        `The account '${account.name}' names no Cloudflare account.`,
      );
    }
    return {
      kind: "account",
      id: account.id,
      slug: account.name,
      type: "cloudflare",
      cloudflareAccountId,
      account,
    };
  }

  /**
   * Whether this target can run these bytes at all.
   *
   * ## ⚠️ Nothing checked this before, and the failure was expensive
   *
   * Push a `node` artifact, deploy it to a Cloudflare host, and you get a
   * broken Worker or a confusing failure deep in the deploy - after an upload
   * has already happened. `manifest.json`'s own doc names the shape of it:
   * "`runtime: node`, spawn a process against a directory with no entry point".
   *
   * ## The error IS the deliverable
   *
   * Two messages, and both name the missing thing rather than saying "not
   * found". The second is what makes the multi-variant model usable: a deploy
   * is a LOOKUP - `artifacts` is unique on `(projectId, app, tag, runtime)`, so
   * one tag names one row per runtime - and a miss has to say exactly which
   * build to produce. It is also the message a Bay deploy hits when the project
   * has only ever built for Cloudflare.
   *
   * ⚠️ The command in that message names `lore apps build`, which is #1812's
   * surface. It has drifted once already: the pre-#27 spelling was
   * `alepha build --runtime=workerd && alepha lore artifacts push`, and both halves
   * changed. The spec pins the string, so #1812 and this cannot silently
   * disagree.
   *
   * `artifacts.runtimes` is read from the manifest at push time, and
   * `acceptedRuntimes` is a property of the target's TYPE.
   */
  public assertRuntime(input: {
    host: { slug: string; type: "bay" | "cloudflare" };
    app: string;
    tag: string;
    /**
     * Every slice the chosen archive carries, in declared order (#Q2462). A
     * `node,workerd` archive passes for a Bay AND for a Cloudflare account.
     */
    runtimes: string[];
    /**
     * The runtimes this app has actually built for this tag, across its
     * archives, so the refusal can tell "wrong variant" from "no variant at
     * all".
     *
     * ⚠️ **Archive runtimes only.** An image row carries a real `runtime`, so
     * feeding every variant here makes a refusal read "It has: node, node" for
     * a tag with a node tarball and a node image - and worse, would claim a
     * `node` build exists for a tag whose only node artifact is an image
     * nothing can deploy. See {@link assertDeployable}.
     */
    available: string[];
  }): void {
    const accepted = acceptedRuntimes(input.host.type);
    if (input.runtimes.some((runtime) => accepted.includes(runtime))) {
      return;
    }

    const wanted = accepted[0] ?? "unknown";
    if (accepted.some((runtime) => input.available.includes(runtime))) {
      throw new BadRequestError(
        `Artifact ${input.app}@${input.tag} carries \`${input.runtimes.join("`, `")}\`; host '${input.host.slug}' (${input.host.type}) runs \`${accepted.join("`, `")}\`.`,
      );
    }

    throw new BadRequestError(
      `${input.app}@${input.tag} has no \`${wanted}\` build. Run \`lore apps build --tag ${input.tag} --env <env>\`, then \`lore artifacts push\`.`,
    );
  }

  /**
   * Refuse a tag whose only variants are images, by name.
   *
   * ⚠️ **This exists so the deploy path can filter AFTER the query rather
   * than inside it.** Reading only `format: archive` rows would make a tag
   * whose sole variant is an image answer "has no artifact tagged '0.30.0'.
   * Push one with `lore artifacts push`" - which is a lie told to somebody who
   * pushed one thirty seconds ago, and sends them to push it again.
   *
   * So the caller reads every variant, partitions on `format`, and calls this
   * when the archive list came back empty and the image list did not. It lives
   * beside {@link assertRuntime} because that is where the other two named
   * refusals live, and a refusal that names the actual state is the whole
   * deliverable of all three.
   *
   * No host type can run an image today: `acceptedRuntimes` is `bay` to
   * `["node"]` and `cloudflare` to `["workerd"]`, and Bay runs Node under
   * systemd rather than containers. The day one can, this is the method that
   * learns about it.
   */
  public assertDeployable(input: {
    host: { slug: string; type: "bay" | "cloudflare" };
    app: string;
    tag: string;
    /**
     * The references of the image variants under this tag, so the refusal can
     * show what the tag DOES have. Never empty when this is called.
     */
    images: Array<string | undefined>;
  }): never {
    const named = input.images.filter((it): it is string => Boolean(it));
    const shown = named.length ? ` (${named.join(", ")})` : "";
    throw new BadRequestError(
      `${input.app}@${input.tag} exists only as a container image${shown}, and Lore cannot deploy an image: host '${input.host.slug}' (${input.host.type}) runs \`${acceptedRuntimes(input.host.type).join("`, `")}\` from a packed build. Push one with \`lore artifacts push\`.`,
    );
  }
}
