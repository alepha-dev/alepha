import { ProjectEvents, ProjectSecurityService } from "@lore/core/api";
import { projects, RELEASE_TAG_PATTERN } from "@lore/core/schemas";
import { $inject, Alepha } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";
import { BadRequestError } from "alepha/server";

import { type AppInstance, appInstances } from "../entities/appInstances.ts";
import { type Artifact, artifacts } from "../entities/artifacts.ts";
import { type Deployment, deployments } from "../entities/deployments.ts";
import { DeployJobs } from "../jobs/DeployJobs.ts";
import { ArtifactService } from "./ArtifactService.ts";
import { DeployService } from "./DeployService.ts";
import { ShipProjectEvents } from "./ShipProjectEvents.ts";

/**
 * A copy that follows a tag (#Q5853): a new build of its app pushed under
 * that tag owes it a deploy of the TAG, not of the build it runs.
 *
 * The owed-redeploy shape of `AppRedeployService`, with no new queue:
 *
 * - **One owed deploy per copy** (`followDueAt`): a push sets it, the
 *   minute job (`AppRedeployJobs`) claims and queues it, a second push
 *   before then changes nothing, and the deploy takes the tag's newest
 *   bytes when it is queued (`latest` is replaced in place).
 * - **Never behind a pending one**: while a deploy of the copy is queued or
 *   running the owed one waits, and the minute job tries again. A deploy is
 *   never cancelled halfway.
 * - **Deployed as the pusher** (`followBy`): their rank must carry
 *   `deploy:manage` and the project must have Ship's `deploy` option, as
 *   for a deploy started by hand. Refused, the owed deploy is blocked with
 *   its reason on the copy (`followError`), and nothing is deployed.
 * - **Its own column**, beside `redeployDueAt`: an owed environment
 *   redeploy and an owed follow deploy never cancel each other.
 * - Turning Follows tag off ({@link setTag}) is the kill switch: it drops
 *   the owed deploy, and the copy keeps what it runs.
 */
export class AppFollowService {
  /**
   * Injected so `artifact.pushed` is in the catalog whatever booted this.
   */
  protected readonly eventDefinitions = $inject(ShipProjectEvents);
  protected readonly alepha = $inject(Alepha);
  protected readonly log = $logger();
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly instances = $repository(appInstances);
  protected readonly deployments = $repository(deployments);
  protected readonly artifactRows = $repository(artifacts);
  protected readonly projects = $repository(projects);
  protected readonly events = $inject(ProjectEvents);
  protected readonly security = $inject(ProjectSecurityService);

  /**
   * A build was pushed: record `artifact.pushed`, and owe every copy
   * following its tag a deploy, which the minute job queues ({@link runDue}),
   * so a burst of pushes within it gives one deploy of the newest bytes.
   *
   * Never thrown: the build is stored already, and a push must not turn red
   * because a copy could not be deployed. A refusal is on the copy.
   *
   * `stored: false` (the same bytes pushed again, a retried CI step) records
   * nothing and owes nothing: there is nothing new to deploy.
   */
  public async pushed(input: {
    artifact: Artifact;
    stored: boolean;
    pushedBy?: string;
  }): Promise<void> {
    if (!input.stored) return;
    const { artifact } = input;
    try {
      await this.record(artifact, input.pushedBy);
    } catch (error) {
      this.log.warn("Could not record artifact.pushed", {
        artifactId: artifact.id,
        error,
      });
    }
    // An image is deployed by no copy here: `DeployService` ships archives.
    if (artifact.format !== ArtifactService.ARCHIVE) return;
    try {
      const followers = await this.instances.findMany({
        where: {
          projectId: { eq: artifact.projectId },
          app: { eq: artifact.app },
          followTag: { eq: artifact.tag },
        },
      });
      for (const copy of followers) {
        if (!(await this.runs(copy, artifact))) continue;
        await this.owe(copy, input.pushedBy);
      }
    } catch (error) {
      this.log.warn("Could not owe the copies following a tag their deploy", {
        artifactId: artifact.id,
        error,
      });
    }
  }

  /**
   * Set or clear the tag a copy follows. Clearing it, or moving it to
   * another tag, drops any deploy still owed for the old one: the kill
   * switch. The copy keeps what it runs.
   */
  public async setTag(
    instance: AppInstance,
    tag: string | null,
  ): Promise<AppInstance> {
    const next = tag?.trim() || null;
    if (next && !RELEASE_TAG_PATTERN.test(next)) {
      throw new BadRequestError(
        `'${next}' is not a tag: letters, digits, dots, hyphens and underscores, starting and ending with a letter or a digit.`,
      );
    }
    if ((instance.followTag ?? null) === next) return instance;
    return await this.instances.updateById(instance.id, {
      followTag: next,
      followDueAt: null,
      followBy: null,
      followError: null,
    } as never);
  }

  /**
   * Run every owed follow deploy that is due. Run each minute by
   * `AppRedeployJobs`, which is what picks up one that waited.
   */
  public async runDue(): Promise<number> {
    const now = new Date(this.dateTime.nowMillis()).toISOString();
    const due = await this.instances.findMany({
      where: { followDueAt: { lte: now } },
      limit: 50,
    });
    let queued = 0;
    for (const instance of due) {
      if (await this.runOne(instance)) queued++;
    }
    return queued;
  }

  /**
   * One copy's owed follow deploy. Answers whether it queued one.
   */
  public async runOne(instance: AppInstance): Promise<boolean> {
    if (!instance.followDueAt) return false;
    // Claimed, so two ticks (or a push and a tick) never queue it twice.
    const claimed = await this.instances.updateMany(
      {
        id: { eq: instance.id },
        followDueAt: { eq: instance.followDueAt },
      },
      { followDueAt: null } as never,
    );
    if (claimed.length === 0) return false;
    // Read again: the tag, and who pushed last, as they are now.
    const copy = await this.instances.findById(instance.id);
    const tag = copy?.followTag;
    if (!copy || !tag) return false;

    const pending = await this.deployments.findMany({
      where: {
        instanceId: { eq: copy.id },
        status: { inArray: ["queued", "running"] },
      },
      columns: ["id"],
      limit: 1,
    });
    if (pending.length > 0) {
      // ⚠️ Not covered by it: what a deploy ships is taken when it is
      // QUEUED. Wait for it, and deploy the tag after.
      // Unless the copy stopped following the tag meanwhile: the kill
      // switch wins.
      await this.instances.updateMany(
        {
          id: { eq: copy.id },
          followTag: { eq: tag },
          followDueAt: { isNull: true },
        },
        { followDueAt: instance.followDueAt } as never,
      );
      return false;
    }

    const refusal = await this.refusal(copy);
    if (refusal) {
      await this.block(copy, refusal);
      return false;
    }
    try {
      const row = await this.deployer().queue({
        projectId: copy.projectId,
        instanceId: copy.id,
        tag,
        createdBy: copy.followBy,
        reason: `Follows ${tag}: a new build was pushed`,
      });
      await this.start(row);
      // Unless a push came meanwhile: it owes the next deploy, as its pusher.
      await this.instances.updateMany(
        { id: { eq: copy.id }, followDueAt: { isNull: true } },
        { followBy: null, followError: null } as never,
      );
      return true;
    } catch (error) {
      await this.block(
        copy,
        error instanceof Error ? error.message : String(error),
      );
      return false;
    }
  }

  /**
   * Why the pusher may not deploy this copy, or nothing when they may: the
   * gate `DeployController.startDeploy` applies to a member, applied to the
   * member who pushed.
   */
  protected async refusal(copy: AppInstance): Promise<string | undefined> {
    if (!copy.followBy) {
      return "No member pushed this build, so nobody deploys it. Deploy it from the Deploy tab.";
    }
    const deploys = await this.security.hasCapabilityOrRefresh(
      copy.projectId,
      "ship",
      "deploy",
    );
    if (!deploys) {
      return "This project does not deploy through Lore: turn on Deploy in Settings.";
    }
    if (
      !(await this.security.holds(
        copy.projectId,
        copy.followBy,
        "deploy:manage",
      ))
    ) {
      return "The member who pushed this build may not deploy (deploy:manage), so it was not deployed.";
    }
    return undefined;
  }

  /**
   * Owe `copy` a follow deploy, as `pushedBy`. Already owed, it stays one
   * owed deploy: only who pushed the newest bytes changes, since they are
   * what it will ship.
   */
  protected async owe(
    copy: AppInstance,
    pushedBy: string | undefined,
  ): Promise<void> {
    await this.instances.updateById(copy.id, {
      followDueAt:
        copy.followDueAt ?? new Date(this.dateTime.nowMillis()).toISOString(),
      followBy: pushedBy ?? null,
      followError: null,
    } as never);
  }

  /**
   * Whether this copy runs a runtime the pushed build carries: a `bun`
   * build pushed beside the `node` one a copy runs owes it nothing. A copy
   * whose running build is unknown (never deployed, or no longer stored)
   * is owed the deploy, and the deploy refuses a tag with no build for it.
   */
  protected async runs(copy: AppInstance, pushed: Artifact): Promise<boolean> {
    const [last] = await this.deployments.findMany({
      where: { instanceId: { eq: copy.id }, status: { eq: "succeeded" } },
      orderBy: [{ column: "createdAt", direction: "desc" }],
      columns: ["artifactId"],
      limit: 1,
    });
    if (!last?.artifactId) return true;
    const running = await this.artifactRows.findById(last.artifactId);
    if (!running) return true;
    return ArtifactService.runtimesOf(pushed).includes(running.runtime);
  }

  protected async block(copy: AppInstance, reason: string): Promise<void> {
    this.log.warn(
      `Follow deploy of ${copy.app}/${copy.env} blocked: ${reason}`,
    );
    // A push that came meanwhile is owed its own try, as its own pusher.
    await this.instances.updateMany(
      { id: { eq: copy.id }, followDueAt: { isNull: true } },
      { followError: reason.slice(0, 1_000) } as never,
    );
  }

  /**
   * A deploy to Cloudflare runs in a job, pushed here as `startDeploy`
   * pushes it; one on a machine already rides on its command.
   */
  protected async start(row: Deployment): Promise<void> {
    if (row.commandId) return;
    await this.alepha
      .inject(DeployJobs)
      .runDeploy.push(
        { deploymentId: row.id, stage: "deploy" },
        { key: DeployJobs.key(row.id) },
      );
  }

  protected async record(
    artifact: Artifact,
    pushedBy: string | undefined,
  ): Promise<void> {
    const project = await this.projects.getById(artifact.projectId);
    const slug = project.slug || `project-${project.id}`;
    await this.events.emit({
      projectId: artifact.projectId,
      name: "artifact.pushed",
      subjectId: artifact.id,
      ...(pushedBy ? { actorId: pushedBy } : {}),
      fields: {
        project: project.title,
        title: `${artifact.app} ${artifact.tag}`,
        url: `/${slug}/artifacts/${encodeURIComponent(artifact.app)}/${encodeURIComponent(artifact.tag)}`,
        artifact_id: artifact.id,
        app: artifact.app,
        tag: artifact.tag,
        runtime: ArtifactService.runtimesOf(artifact).join(","),
        format: artifact.format,
        commit: artifact.commitSha ?? null,
        digest: artifact.sha256,
        pushed_by: pushedBy ?? null,
      },
    });
  }

  /**
   * Resolved where it is used: `DeployService` reaches services that would
   * otherwise make a cycle with the ones calling {@link setTag}.
   */
  protected deployer(): DeployService {
    return this.alepha.inject(DeployService);
  }
}
