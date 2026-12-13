import { accounts, projects, type Host, hosts } from "@lore/core/schemas";
import { $hook } from "alepha";
import { $repository } from "alepha/orm";
import { BadRequestError } from "alepha/server";

import { type AppInstance, appInstances } from "../entities/appInstances.ts";
import type { DeployTarget } from "./DeployGate.ts";

/**
 * What naming reads of a deploy target: a host or an account (#Q4959).
 */
type NameTarget = {
  kind: "host" | "account" | "machine";
  id: string;
  type: Host["type"];
  cloudflareAccountId?: string;
};

/**
 * The name a deployed copy carries in its host, decided on its first deploy
 * and read back on every one after (`appInstances.resourceName`).
 *
 * One owner for both deploy paths: a Cloudflare deploy (`DeployService`) names
 * its Worker, D1, R2, KV and queue with it, and a Bay deploy
 * (`HostCommandController`) sends the project segment Bay composes its
 * instance key, directory and default subdomain from. Both need the same three
 * rules, so they live here once.
 *
 * ## ⚠️ Why the project is in the name at all
 *
 * With the app alone, two Lore projects that each call an app `api` and deploy
 * `production` onto one host compute one name: one Worker, one database, one
 * Bay directory, silently shared, each deploy overwriting the other.
 *
 * ## ⚠️ Why it is stored rather than recomputed
 *
 * The project's slug moves when the project is renamed, and neither Cloudflare
 * nor a Bay machine renames anything: a recomputed name is an empty database
 * or an empty instance beside the live one. Stored, a rename moves nothing.
 */
export class ResourceNameService {
  protected readonly instances = $repository(appInstances);
  protected readonly hosts = $repository(hosts);
  protected readonly accounts = $repository(accounts);
  protected readonly projects = $repository(projects);

  /**
   * The copy's name: the stored one, or a fresh one stored now.
   *
   * ⚠️ **Stored BEFORE the deploy, not after it.** A deploy that fails halfway
   * may already have created the database or the instance under this name.
   * Written first, the retry comes back to it even if the project was renamed
   * in between; written after success, it would not.
   */
  public async resolve(
    instance: AppInstance,
    where: Host | DeployTarget,
  ): Promise<string> {
    const target = this.targetOf(where);
    const name = instance.resourceName ?? (await this.derive(instance, target));
    await this.assertFree(instance, target, name);
    // An account target is vouched for with the name (#Q4959): the
    // Cloudflare account it writes into is the place the name lives, so the
    // copy keeps holding it there even after it is pointed elsewhere.
    const vouch =
      target.kind === "account" && instance.resourceAccountId !== target.id;
    if (!instance.resourceName || vouch) {
      await this.instances.updateById(instance.id, {
        resourceName: name,
        ...(vouch ? { resourceAccountId: target.id } : {}),
      });
    }
    return name;
  }

  /**
   * A host or a deploy target, as the one shape naming reads.
   */
  protected targetOf(where: Host | DeployTarget): NameTarget {
    if ("kind" in where) {
      return {
        kind: where.kind,
        id: where.id,
        type: where.type,
        cloudflareAccountId: where.cloudflareAccountId,
      };
    }
    return {
      kind: "host",
      id: where.id,
      type: where.type,
      cloudflareAccountId: where.accountId ?? undefined,
    };
  }

  /**
   * A Bay deploy that came back `done` vouches for its copy: it now runs as
   * its name on that host (`resourceHostId`), which is what lets its
   * Backups tab drive the instance.
   *
   * ⚠️ **On success, never when queued.** A deploy refused, failed or timed
   * out never replaced what ran under that name, which may be another
   * project's instance (a copy moved away and still running there): vouching
   * at queue time handed its backups and restores to whoever clicked deploy.
   */
  protected readonly onCommandProgressed = $hook({
    on: "host:command:progressed",
    handler: async ({ command }) => {
      if (command.kind !== "deploy" || command.status !== "done") {
        return;
      }
      const { app, environment, project } = command.payload;
      if (!app || !environment) {
        return;
      }
      const name = project
        ? `${project}-${app}-${environment}`
        : `${app}-${environment}`;
      const copy = await this.instances.findOne({
        where: {
          hostId: { eq: command.hostId },
          resourceName: { eq: name },
        },
      });
      if (copy && copy.resourceHostId !== command.hostId) {
        await this.instances.updateById(copy.id, {
          resourceHostId: command.hostId,
        });
      }
    },
  });

  /**
   * The machine twin of {@link onCommandProgressed} (#Q5091): a machine's
   * `deploy` that came back `done` vouches for its copy on that machine.
   * `resourceHostId` holds the machine's id, a soft reference like the
   * `hostId` a stack deploy writes for a machine: ids never collide, and
   * every reader compares it with the id of the target it holds.
   */
  protected readonly onMachineCommandProgressed = $hook({
    on: "machine:command:progressed",
    handler: async ({ command }) => {
      if (command.kind !== "deploy" || command.status !== "done") {
        return;
      }
      const { app, environment, project, stack } = command.payload;
      if (!app || !environment || stack) {
        return;
      }
      const name = project
        ? `${project}-${app}-${environment}`
        : `${app}-${environment}`;
      const copy = await this.instances.findOne({
        where: {
          machineId: { eq: command.machineId },
          resourceName: { eq: name },
        },
      });
      if (copy && copy.resourceHostId !== command.machineId) {
        await this.instances.updateById(copy.id, {
          resourceHostId: command.machineId,
        });
      }
    },
  });

  /**
   * The project segment a Bay deploy sends, taken from the stored name.
   *
   * Bay composes `<project>-<app>` from the command's three strings, so the
   * segment is the stored name with `-<app>-<env>` taken off. `undefined`
   * means a name with no project segment, which is what a project with no slug
   * always deployed as, and the command then carries no `project` at all.
   *
   * ⚠️ **Refused when the copy's app or env was renamed since.** The command
   * carries them as they are NOW, so Bay would compose a different key and
   * start a new, empty instance beside the one this name belongs to. Nothing
   * on the wire can express the old names, so the refusal is the whole fix.
   */
  public projectSegmentOf(
    instance: AppInstance,
    name: string,
  ): string | undefined {
    const bare = `${instance.app}-${instance.env}`;
    if (name === bare) {
      return undefined;
    }
    const suffix = `-${bare}`;
    if (name.endsWith(suffix) && name.length > suffix.length) {
      return name.slice(0, -suffix.length);
    }
    throw new BadRequestError(
      `${instance.app}/${instance.env} was first deployed to this machine as \`${name}\`. Bay names an instance after the app and environment it is sent, so this deploy would start a new, empty instance beside it. Rename the copy back to the names it was deployed under.`,
    );
  }

  /**
   * The name a copy would take if it deployed for the first time now.
   *
   * ⚠️ **Cloudflare** composes it the way `NamingService.forContext` does: the
   * runner used to hand `<project>-<app>` in as the platform name, and the
   * service slugifies that and the env separately, then joins them. Slugifying
   * the whole string in one go truncates at a different place past 63
   * characters, which is where a stored name and a recomputed one would part.
   *
   * ⚠️ **Bay** takes the three strings as they are, because that is what the
   * machine joins: a slugified name would not strip back to the segment Bay
   * has been composing. A project with no slug sent no segment before this
   * existed, and still sends none, so its live instance does not move.
   */
  protected async derive(
    instance: AppInstance,
    host: NameTarget,
  ): Promise<string> {
    const project = await this.projects.findById(instance.projectId);
    if (host.type === "bay") {
      return project?.slug
        ? `${project.slug}-${instance.app}-${instance.env}`
        : `${instance.app}-${instance.env}`;
    }
    // `slug` is optional on the column; the id is the stable fallback the rest
    // of the app already uses when a title produces nothing sluggable.
    const slug = project?.slug || `project-${instance.projectId}`;
    return `${this.slugify(`${slug}-${instance.app}`)}-${this.slugify(instance.env)}`;
  }

  /**
   * Refuse a name another copy already holds in the same place.
   *
   * ## ⚠️ A rename frees a slug, and the next project may take it
   *
   * `project1` renamed to `project2` keeps `project1-app1-env1`. A new project
   * called `project1` would derive the very same name: `ensureD1` / `ensureR2`
   * resolve by NAME, so its first Cloudflare deploy would attach to the other
   * project's live database, and on Bay it would replace the other project's
   * instance. Moving a copy to a host that already holds its name ends the
   * same way.
   *
   * The place is the Cloudflare ACCOUNT for a Cloudflare target, because two
   * hosts, two Lore accounts, or a host and an account may hold one
   * (#Q4959), and the host itself for a Bay machine. The other copy is not
   * named: it may belong to a project the caller cannot see.
   */
  protected async assertFree(
    instance: AppInstance,
    host: NameTarget,
    name: string,
  ): Promise<void> {
    const cloudflareAccountId = host.cloudflareAccountId;
    const hostScope = cloudflareAccountId
      ? (
          await this.hosts.findMany({
            where: { accountId: { eq: cloudflareAccountId } },
            columns: ["id"],
          })
        ).map((it) => it.id)
      : host.kind === "host"
        ? [host.id]
        : [];
    // A machine is its own place (#Q5091), as a Bay host is: the copies
    // pointed at it, and those last deployed there (`resourceHostId` holds
    // the machine's id for a machine, see `onMachineCommandProgressed`).
    const machineScope = host.kind === "machine" ? [host.id] : [];
    // `config` is JSON, so the Cloudflare account id is matched here rather
    // than in the query; Cloudflare accounts are few.
    const accountScope = cloudflareAccountId
      ? (
          await this.accounts.findMany({
            where: { provider: { eq: "cloudflare" } },
            columns: ["id", "config"],
          })
        )
          .filter((it) => it.config?.accountId === cloudflareAccountId)
          .map((it) => it.id)
      : [];
    // A copy moved away keeps running under its name where it last deployed
    // (`resourceHostId`, `resourceAccountId`) until somebody removes it
    // there: that name is not free either. `inArray` refuses an empty list,
    // so each scope joins only when it holds something.
    const or = [
      ...(hostScope.length > 0
        ? [
            { hostId: { inArray: hostScope } },
            { resourceHostId: { inArray: hostScope } },
          ]
        : []),
      ...(machineScope.length > 0
        ? [
            { machineId: { inArray: machineScope } },
            { resourceHostId: { inArray: machineScope } },
          ]
        : []),
      ...(accountScope.length > 0
        ? [
            { accountId: { inArray: accountScope } },
            { resourceAccountId: { inArray: accountScope } },
          ]
        : []),
    ];
    if (or.length === 0) {
      return;
    }
    const holder = await this.instances.findOne({
      where: {
        or,
        resourceName: { eq: name },
        id: { ne: instance.id },
      },
    });
    if (!holder) {
      return;
    }
    throw new BadRequestError(
      cloudflareAccountId
        ? `Another copy in this Cloudflare account is already named \`${name}\`, and deploying would share its Worker, database and bucket. Point ${instance.app}/${instance.env} at another host or account, or rename this project before its first deploy.`
        : `Another copy on this Bay machine is already named \`${name}\`, and deploying would replace its instance. Point ${instance.app}/${instance.env} at another host, or rename this project before its first deploy.`,
    );
  }

  /**
   * ⚠️ Must match `NamingService.slugify`, which is what actually names the
   * Cloudflare resources. It lives in `alepha/cli/infra-lib` beside a class
   * that pulls a Cloudflare client in, so it is restated rather than imported
   * - and the 63-character slice is part of the contract, not a detail.
   */
  protected slugify(name: string): string {
    return name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 63);
  }
}
