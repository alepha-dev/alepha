import { $inject, Alepha } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";

import { type AppInstance, appInstances } from "../entities/appInstances.ts";
import { type Deployment, deployments } from "../entities/deployments.ts";
import { DeployJobs } from "../jobs/DeployJobs.ts";
import { DeployService } from "./DeployService.ts";

/**
 * Redeploys a copy whose environment changed (#Q4603): its persona mode, its
 * protection. Those changes otherwise wait for the next deploy.
 *
 * - **Debounced**: a change owes a redeploy a minute from now, and a second
 *   change within that minute pushes it back, so a burst of edits gives one.
 * - **An ordinary deploy** of the artifact the copy runs
 *   (`DeployService.redeploy`), through the gate and the queue, on
 *   Cloudflare and on a Bay alike: not the version rollback, which keeps the
 *   old bindings. Its log says why ("persona mode changed", "protection
 *   changed").
 * - **Never behind a pending one**: a copy with a deploy queued or running
 *   waits for it, then is redeployed, since what a deploy carries is taken
 *   when it is queued.
 * - **Blocked, with the reason**: a refusal is kept on the copy and shown
 *   on its personas and its Settings (Protect the app), until a redeploy from
 *   there ({@link redeployNow}, #Q4796) or any deploy of the copy that ends
 *   well ({@link delivered}, #Q6923).
 */
export class AppRedeployService {
  protected readonly alepha = $inject(Alepha);
  protected readonly instances = $repository(appInstances);
  protected readonly deployments = $repository(deployments);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly log = $logger();

  /**
   * How long after the last change the redeploy waits.
   */
  public static readonly DEBOUNCE_MS = 60_000;

  /**
   * Owe `instance` a redeploy, for `reason`.
   */
  public async schedule(copy: AppInstance, reason: string): Promise<void> {
    // Read again: a caller's row may predate the reason another change added.
    const instance = (await this.instances.findById(copy.id)) ?? copy;
    const reasons = new Set(
      (instance.redeployReason ?? "").split(", ").filter(Boolean),
    );
    reasons.add(reason);
    await this.instances.updateById(instance.id, {
      redeployDueAt: new Date(
        this.dateTime.nowMillis() + AppRedeployService.DEBOUNCE_MS,
      ).toISOString(),
      redeployReason: [...reasons].join(", ").slice(0, 200),
    });
  }

  /**
   * Run every redeploy that is due.
   */
  public async runDue(): Promise<number> {
    const now = new Date(this.dateTime.nowMillis()).toISOString();
    const due = await this.instances.findMany({
      where: { redeployDueAt: { lte: now } },
      limit: 50,
    });
    let queued = 0;
    for (const instance of due) {
      if (await this.runOne(instance)) queued++;
    }
    return queued;
  }

  /**
   * One copy's owed redeploy. Answers whether it queued one.
   */
  public async runOne(instance: AppInstance): Promise<boolean> {
    if (!instance.redeployDueAt) return false;
    // Claimed, so two ticks (or a tick and a test) never queue it twice, and
    // a change that pushed it back meanwhile is left for its own minute.
    const claimed = await this.instances.updateMany(
      {
        id: { eq: instance.id },
        redeployDueAt: { eq: instance.redeployDueAt },
      },
      { redeployDueAt: null } as never,
    );
    if (claimed.length === 0) return false;
    const pending = await this.deployments.findMany({
      where: {
        instanceId: { eq: instance.id },
        status: { inArray: ["queued", "running"] },
      },
      columns: ["id", "status"],
    });
    if (pending.length > 0) {
      // ⚠️ Not covered by it: the mode a deployment records is taken when
      // it is QUEUED. Wait for it, and redeploy after.
      await this.instances.updateById(instance.id, {
        redeployDueAt: instance.redeployDueAt,
      });
      return false;
    }
    const [shipped] = await this.deployments.findMany({
      where: { instanceId: { eq: instance.id }, status: { eq: "succeeded" } },
      columns: ["id"],
      limit: 1,
    });
    if (!shipped || (await this.redeployer().deployedOutside(instance))) {
      // Never deployed: its first deploy carries the change. Deployed outside
      // Lore (#Q6509): Lore has nothing to redeploy, and no blocked redeploy
      // to report.
      await this.settle(instance);
      return false;
    }
    try {
      const row = await this.redeployer().redeploy({
        projectId: instance.projectId,
        instanceId: instance.id,
        reason: instance.redeployReason || "environment changed",
      });
      await this.settle(instance);
      await this.dispatch(row);
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.log.warn(
        `Redeploy of ${instance.app}/${instance.env} blocked: ${message}`,
      );
      await this.instances.updateById(instance.id, {
        redeployDueAt: null,
        redeployError: message.slice(0, 1_000),
      } as never);
      return false;
    }
  }

  /**
   * Redeploy the copy now, by hand: what Settings' "Try again" on a blocked
   * redeploy calls (#Q4796). A refusal is the caller's to show, and the
   * owed redeploy stays blocked with its reason; once queued, nothing is
   * owed any more.
   */
  public async redeployNow(
    instance: AppInstance,
    reason: string,
    createdBy?: string,
  ): Promise<{ id: string }> {
    const row = await this.redeployer().redeploy({
      projectId: instance.projectId,
      instanceId: instance.id,
      reason,
      createdBy,
    });
    await this.settle(instance);
    await this.dispatch(row);
    return row;
  }

  /**
   * A deploy of the copy ended well: what was blocked is live, so the copy
   * stops saying otherwise (#Q6923).
   *
   * That deploy was queued after the blocked change, whichever it is:
   * {@link runOne} never tries a redeploy, so never blocks one, while a deploy
   * is pending. A change made since the deploy was queued is still waiting in
   * `redeployDueAt`, and stays owed with its reason.
   *
   * `copy` is the row as it was read before that deploy's end was written:
   * once it is, a tick may block a newer change, and only the block read then
   * is cleared.
   *
   * ⚠️ Not for a fast rollback, which puts an old version back with the
   * bindings it had. Never throws: the deploy is live whatever this writes.
   */
  public async delivered(
    copy: Pick<AppInstance, "id" | "redeployError">,
  ): Promise<void> {
    if (!copy.redeployError) return;
    const blocked = {
      id: { eq: copy.id },
      redeployError: { eq: copy.redeployError },
    };
    try {
      await this.instances.updateMany(
        { ...blocked, redeployDueAt: { isNull: true } },
        { redeployReason: null, redeployError: null } as never,
      );
      await this.instances.updateMany(blocked, {
        redeployError: null,
      } as never);
    } catch (error) {
      this.log.warn("A blocked redeploy could not be cleared", {
        instanceId: copy.id,
        error,
      });
    }
  }

  /**
   * Push the run of a deployment Lore itself runs (#Q5865): a Cloudflare
   * deploy, as `DeployController.startDeploy` pushes it. A deploy to a Bay
   * machine rides on its command (`commandId`) and needs none; without this
   * push a Cloudflare redeploy sat `queued` until the sweep failed it.
   */
  protected async dispatch(row: Deployment): Promise<void> {
    if (row.commandId || row.status !== "queued") return;
    try {
      await this.alepha
        .inject(DeployJobs)
        .runDeploy.push(
          { deploymentId: row.id, stage: "deploy" },
          { key: DeployJobs.key(row.id) },
        );
    } catch (error) {
      // Queued all the same: the copy is not blocked, and the sweep fails
      // the row if no run ever takes it.
      this.log.warn("A redeploy's run could not be pushed", {
        deploymentId: row.id,
        error,
      });
    }
  }

  /**
   * Resolved where it is used: `DeployService` reaches services that would
   * otherwise make a cycle with the ones calling {@link schedule}.
   */
  protected redeployer(): DeployService {
    return this.alepha.inject(DeployService);
  }

  protected async settle(instance: AppInstance): Promise<void> {
    await this.instances.updateById(instance.id, {
      redeployDueAt: null,
      redeployReason: null,
      redeployError: null,
    } as never);
  }
}
