import { AccountService, ProjectSecurityService } from "@lore/core/api";
import { comments, projects } from "@lore/core/schemas";
import { $inject } from "alepha";
import {
  $repository,
  DatabaseProvider,
  DbConflictError,
  type UpdateOptions,
} from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { BadRequestError, ConflictError, NotFoundError } from "alepha/server";

import { type AppInstance, appInstances } from "../entities/appInstances.ts";
import { artifacts } from "../entities/artifacts.ts";
import { deployments } from "../entities/deployments.ts";
import { monitors } from "../entities/monitors.ts";
import { projectErrorEvents } from "../entities/projectErrorEvents.ts";
import { projectErrors } from "../entities/projectErrors.ts";
import { sigils } from "../entities/sigils.ts";
import type { AppMoveResult } from "../schemas/appMoveResultSchema.ts";
import { AppPersonaModeService } from "./AppPersonaModeService.ts";
import { StackMachines } from "./StackMachines.ts";

/**
 * Moves an app, with every copy of it, to another project (#Q6238). Nothing
 * is redeployed: the copies keep their ids, stored resource names, addresses,
 * secrets and sigils, so what runs goes on running and reporting.
 *
 * The whole app and never one copy: builds are keyed by the app's name, and
 * the copies left behind would need the ones a moved copy rolls back to.
 *
 * What the app owns moves: copies, sigils, deploys, builds, monitors, and the
 * errors it was the last to report. Rows below those are keyed by their
 * parent's global id and follow. What describes the project stays: its ignore
 * rules, registry credentials, dashboards, automations and audit trail.
 */
export class AppMoveService {
  protected readonly database = $inject(DatabaseProvider);
  protected readonly security = $inject(ProjectSecurityService);
  protected readonly accounts = $inject(AccountService);
  protected readonly machines = $inject(StackMachines);
  protected readonly projects = $repository(projects);
  protected readonly instances = $repository(appInstances);
  protected readonly sigils = $repository(sigils);
  protected readonly deployments = $repository(deployments);
  protected readonly artifacts = $repository(artifacts);
  protected readonly monitors = $repository(monitors);
  protected readonly errors = $repository(projectErrors);
  protected readonly errorEvents = $repository(projectErrorEvents);
  protected readonly comments = $repository(comments);

  /**
   * What handing an app over takes, in both projects: its record, the
   * credential it reports with, and the environment it is deployed with. One
   * less in the project it leaves would let a member read, in a project of
   * their own, secrets they may not touch here.
   */
  protected static readonly PERMISSIONS = [
    "app:manage",
    "sigil:manage",
    "deploy:manage",
  ];

  /**
   * A move edits nothing: `updatedAt` and `version` stay.
   */
  protected static readonly WRITE: UpdateOptions = {
    touch: false,
    version: false,
  };

  public async move(
    projectId: number,
    app: string,
    targetId: number,
    user: UserAccountToken,
  ): Promise<AppMoveResult> {
    if (targetId === projectId) {
      throw new BadRequestError("The app is already in this project");
    }
    const target = await this.projects.findById(targetId);
    if (!target) {
      throw new BadRequestError("No such project");
    }
    // ⚠️ ranks: imperative. The target is a project the path does not name.
    for (const permission of AppMoveService.PERMISSIONS) {
      await this.security.assertRankIn(
        projectId,
        permission,
        user,
        "the app's project",
      );
      await this.security.assertRankIn(
        targetId,
        permission,
        user,
        "the target",
      );
    }
    await this.security.assertCapability(targetId, "ship", {
      action: "move an app there",
    });

    const copies = await this.instances.findMany({
      where: { projectId: { eq: projectId }, app: { eq: app } },
      orderBy: { column: "env", direction: "asc" },
    });
    if (copies.length === 0) {
      throw new NotFoundError("App not found");
    }
    const taken = await this.instances.findOne({
      where: { projectId: { eq: targetId }, app: { eq: app } },
    });
    if (taken) {
      throw new ConflictError(
        `${target.title} already has an app named "${app}": rename one of them first`,
      );
    }
    for (const copy of copies) {
      await this.assertMovable(copy, targetId, target.title);
    }

    const from = await this.projects.getById(projectId);
    const moved = await this.write(projectId, targetId, app, copies);
    const named = (it: { id: number; title: string; slug?: string }) => ({
      id: it.id,
      title: it.title,
      ...(it.slug ? { slug: it.slug } : {}),
    });
    return {
      app,
      envs: copies.map((copy) => copy.env),
      from: named(from),
      to: named(target),
      ...moved,
    };
  }

  /**
   * Refuses a copy the target could not deploy again, or one that something
   * of the project it leaves still holds.
   */
  protected async assertMovable(
    copy: AppInstance,
    targetId: number,
    target: string,
  ): Promise<void> {
    const name = `${copy.app}/${copy.env}`;
    if (copy.stackEnvironmentId) {
      throw new ConflictError(
        `${name} is part of a stack, which stays in this project: detach it from the stack first`,
      );
    }
    if (AppPersonaModeService.modeOf(copy) !== "off") {
      throw new ConflictError(
        `${name} lets this project's personas sign in: turn persona sign-in off first`,
      );
    }
    const running = await this.deployments.findOne({
      where: {
        instanceId: { eq: copy.id },
        status: { inArray: ["queued", "running"] },
      },
    });
    if (running) {
      throw new ConflictError(
        `${name} is being deployed: move the app once that is done`,
      );
    }

    // `resourceHostId` holds a machine's id for a copy last deployed on one,
    // and may name a retired host nobody holds any more: only a machine that
    // still exists is asked about.
    const machineIds = new Set(
      [copy.machineId, copy.resourceHostId].filter((id) => id !== undefined),
    );
    for (const machineId of machineIds) {
      if (await this.machines.lent(targetId, machineId)) continue;
      const here = await this.machines.lent(copy.projectId, machineId);
      if (!here && machineId !== copy.machineId) continue;
      throw new ConflictError(
        `${name} runs on the machine "${here?.slug ?? machineId}", which ${target} does not have: lend it to ${target} first`,
      );
    }
    const accountIds = new Set(
      [copy.accountId, copy.resourceAccountId].filter((id) => id !== undefined),
    );
    for (const accountId of accountIds) {
      const refusal = await this.accounts.refusalFor(
        targetId,
        { id: accountId },
        "deploy",
      );
      if (!refusal) continue;
      const account = await this.accounts.get(accountId).catch(() => undefined);
      // The account its resources were named in may be gone since.
      if (!account && accountId !== copy.accountId) continue;
      throw new ConflictError(
        `${name} deploys through the account "${account?.name ?? accountId}", which ${target} cannot deploy with: lend it to ${target} first`,
      );
    }
  }

  /**
   * Every row of the app, in one transaction: half a move would leave a
   * sigil reporting to a project that no longer has its app.
   */
  protected async write(
    projectId: number,
    targetId: number,
    app: string,
    copies: AppInstance[],
  ): Promise<{ artifacts: number; artifactsKept: number; errors: number }> {
    const ids = copies.map((copy) => copy.id);
    const sigilIds = copies
      .map((copy) => copy.sigilId)
      .filter((id) => id !== undefined);
    const write = AppMoveService.WRITE;
    const to = { projectId: targetId };
    try {
      return await this.database.transactional(async () => {
        const moved = await this.instances.updateMany(
          {
            id: { inArray: ids },
            projectId: { eq: projectId },
            app: { eq: app },
          },
          to,
          write,
        );
        if (moved.length !== ids.length) {
          throw new ConflictError(
            "The app changed meanwhile; read it again and retry",
          );
        }
        if (sigilIds.length > 0) {
          await this.sigils.updateMany(
            { id: { inArray: sigilIds } },
            to,
            write,
          );
        }
        await this.deployments.updateMany(
          { instanceId: { inArray: ids } },
          to,
          write,
        );
        const builds = await this.moveArtifacts(projectId, targetId, app);
        const watched = await this.monitors.findMany({
          where: { appInstanceId: { inArray: ids } },
          columns: ["id"],
        });
        if (watched.length > 0) {
          await this.monitors.updateMany(
            { id: { inArray: watched.map((it) => it.id) } },
            to,
            write,
          );
        }
        const errors = await this.moveErrors(
          projectId,
          targetId,
          sigilIds,
          watched.map((it) => it.id),
        );
        return { ...builds, errors };
      });
    } catch (error) {
      if (error instanceof DbConflictError) {
        throw new ConflictError(
          `The target already holds something under a name of "${app}": nothing was moved`,
        );
      }
      throw error;
    }
  }

  /**
   * The app's builds. One the target already holds under the same key (its CI
   * started pushing there before the move) keeps the target's row, the newer
   * push, as in a project merge.
   */
  protected async moveArtifacts(
    projectId: number,
    targetId: number,
    app: string,
  ): Promise<{ artifacts: number; artifactsKept: number }> {
    const read = (project: number) =>
      this.artifacts.findMany({
        where: { projectId: { eq: project }, app: { eq: app } },
        columns: ["id", "tag", "runtime", "format"],
      });
    const keyOf = (it: { tag: string; runtime: string; format: string }) =>
      `${it.tag} ${it.runtime} ${it.format}`;
    const held = new Set((await read(targetId)).map(keyOf));
    const rows = await read(projectId);
    const dropped = rows.filter((row) => held.has(keyOf(row)));
    if (dropped.length > 0) {
      await this.artifacts.deleteMany({
        id: { inArray: dropped.map((row) => row.id) },
      });
    }
    await this.artifacts.updateMany(
      { projectId: { eq: projectId }, app: { eq: app } },
      { projectId: targetId },
      AppMoveService.WRITE,
    );
    return {
      artifacts: rows.length - dropped.length,
      artifactsKept: dropped.length,
    };
  }

  /**
   * The errors these sigils were the last to report, and the outages of these
   * monitors, with their thread. An error the target already has under the
   * same fingerprint is folded into it: the target's triage stands, the
   * occurrences add up and both histories are kept.
   */
  protected async moveErrors(
    projectId: number,
    targetId: number,
    sigilIds: string[],
    monitorIds: string[],
  ): Promise<number> {
    // An outage's fingerprint names its project (`UptimeErrorService`).
    const outages = new Map(
      monitorIds.map((id) => [
        `uptime:${projectId}:${id}`,
        `uptime:${targetId}:${id}`,
      ]),
    );
    const or = [
      ...(sigilIds.length > 0 ? [{ sigilId: { inArray: sigilIds } }] : []),
      ...(outages.size > 0
        ? [{ fingerprint: { inArray: [...outages.keys()] } }]
        : []),
    ];
    if (or.length === 0) return 0;
    const rows = await this.errors.findMany({
      where: { projectId: { eq: projectId }, or },
    });
    if (rows.length === 0) return 0;

    const fingerprintOf = (row: { fingerprint: string }) =>
      outages.get(row.fingerprint) ?? row.fingerprint;
    const held = new Map(
      (
        await this.errors.findMany({
          where: {
            projectId: { eq: targetId },
            fingerprint: { inArray: rows.map(fingerprintOf) },
          },
        })
      ).map((row) => [row.fingerprint, row]),
    );

    const whole: number[] = [];
    for (const row of rows) {
      const twin = held.get(fingerprintOf(row));
      if (!twin) {
        whole.push(row.id);
        if (outages.has(row.fingerprint)) {
          await this.errors.updateById(row.id, {
            fingerprint: fingerprintOf(row),
          });
        }
        continue;
      }
      const newer = row.lastSeenAt > twin.lastSeenAt;
      await this.errors.updateById(twin.id, {
        count: Number(twin.count) + Number(row.count),
        firstSeenAt:
          row.firstSeenAt < twin.firstSeenAt
            ? row.firstSeenAt
            : twin.firstSeenAt,
        ...(newer ? { lastSeenAt: row.lastSeenAt, sigilId: row.sigilId } : {}),
      });
      await this.errorEvents.updateMany(
        { projectErrorId: { eq: row.id } },
        { projectErrorId: twin.id },
      );
      await this.comments.updateMany(
        { subjectType: { eq: "error" }, subjectId: { eq: row.id } },
        { projectId: targetId, subjectId: twin.id },
        AppMoveService.WRITE,
      );
      await this.errors.deleteById(row.id);
    }
    if (whole.length > 0) {
      await this.errors.updateMany(
        { id: { inArray: whole } },
        { projectId: targetId },
      );
      await this.comments.updateMany(
        { subjectType: { eq: "error" }, subjectId: { inArray: whole } },
        { projectId: targetId },
        AppMoveService.WRITE,
      );
    }
    return rows.length;
  }
}
