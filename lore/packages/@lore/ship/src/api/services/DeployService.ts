import { acceptedRuntimes } from "@lore/core/schemas";
import { $inject, AlephaError } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";
import { BadRequestError, NotFoundError } from "alepha/server";

import { type AppInstance, appInstances } from "../entities/appInstances.ts";
import { type Artifact, artifacts } from "../entities/artifacts.ts";
import { type Deployment, deployments } from "../entities/deployments.ts";
import { AppPersonaModeService } from "./AppPersonaModeService.ts";
import { AppSecretService } from "./AppSecretService.ts";
import { AppService } from "./AppService.ts";
import { ArtifactService } from "./ArtifactService.ts";
import { DeployGate, type DeployTarget } from "./DeployGate.ts";
import { DeployLimits } from "./DeployLimits.ts";
import { DeployRegistry } from "./DeployRegistry.ts";
import { type DeployRequest, DeployRunner } from "./DeployRunner.ts";
import { ResourceNameService } from "./ResourceNameService.ts";
import { StackDeployService } from "./StackDeployService.ts";
import { StackMachines } from "./StackMachines.ts";

/**
 * Starting a deploy, and running one.
 *
 * The two are separate on purpose. {@link queue} is what an HTTP request does:
 * check, write a row, hand the id back. {@link run} is what the job does, and
 * it can take tens of seconds.
 */
export class DeployService {
  protected readonly log = $logger();
  protected readonly rows = $repository(deployments);
  protected readonly instances = $repository(appInstances);
  protected readonly artifacts = $repository(artifacts);
  protected readonly secrets = $inject(AppSecretService);
  protected readonly apps = $inject(AppService);
  protected readonly gate = $inject(DeployGate);
  protected readonly limits = $inject(DeployLimits);
  protected readonly runner = $inject(DeployRunner);
  protected readonly registry = $inject(DeployRegistry);
  protected readonly names = $inject(ResourceNameService);
  protected readonly stackDeploys = $inject(StackDeployService);
  protected readonly onMachines = $inject(StackMachines);
  protected readonly dateTime = $inject(DateTimeProvider);

  /**
   * Write the row a deploy will be followed through.
   *
   * ⚠️ **The snapshot is taken here**, at the moment of the request, and never
   * updated. Pushing `latest` replaces the artifact row, so a deployment
   * carrying only `artifactId` would start claiming it shipped bytes it never
   * saw.
   */
  public async queue(input: {
    projectId: number;
    instanceId: string;
    tag: string;
    createdBy?: string;
    /**
     * Whether this copy should be given a sigil before it ships.
     *
     * Three states, and the middle one is the default: `true` mints one even
     * for a build that does not ask, `false` mints none, and **absent means
     * "do what the build declares"**.
     */
    sigil?: boolean;
    /**
     * Deploy this stored build of the tag and no other (#Q4615, #Q4603): a
     * redeploy of what the copy runs, even if the tag has moved since, or a
     * specific archive variant picked from the UI.
     */
    artifactId?: string;
    /**
     * Pick the stored archive carrying this runtime when a tag holds more than
     * one runnable variant (for example `bun` alongside `node` on a Bay host).
     */
    runtime?: string;
    /**
     * How many replicas a copy on a machine runs from this deploy on.
     * Absent, the count it ran at; a Cloudflare deploy refuses it.
     */
    replicas?: number;
    /**
     * Why Lore queued it itself, written first on the deployment's log
     * ("protection changed", "personas updated").
     */
    reason?: string;
  }): Promise<Deployment> {
    const instance = await this.instances.findOne({
      where: {
        id: { eq: input.instanceId },
        projectId: { eq: input.projectId },
      },
    });
    if (!instance) {
      throw new NotFoundError("No such deployed copy in this project.");
    }
    // A member of a stack deploys through it: its host is the stack
    // environment's, and only its own service is redeployed (#Q2695).
    if (instance.stackEnvironmentId) {
      if (input.replicas) {
        throw new BadRequestError(
          `${instance.app}/${instance.env} is a service of a stack: its replicas are \`x-lore.replicas\` in the stack's compose file, or a scale from the machine's Apps tab.`,
        );
      }
      return await this.stackDeploys.deployMember({
        instance,
        tag: input.tag,
        createdBy: input.createdBy,
      });
    }
    // ⚠️ The same gate the run applies, here too. A queued row for a deploy
    // that can never run is a row somebody has to explain, and the caller is
    // holding a request that can carry the reason.
    const host = await this.gate.assert(instance);
    if (input.replicas && host.kind !== "machine") {
      throw new BadRequestError(
        `${instance.app}/${instance.env} does not deploy to a machine, so it has no replicas to set.`,
      );
    }

    // Every variant of this tag, because the refusal has to tell "wrong
    // variant" from "no variant at all" - `artifacts` is unique on
    // `(projectId, app, tag, runtime, format)`, so one tag names one row per
    // runtime AND format.
    //
    // ⚠️ **Every variant, then partitioned here - never `format: archive` in
    // the WHERE.** Filtering in the query makes a tag whose only variant is an
    // image answer "has no artifact tagged", which is a lie to somebody who
    // just pushed one.
    const variants = await this.artifacts.findMany({
      where: {
        projectId: { eq: input.projectId },
        app: { eq: instance.app },
        tag: { eq: input.tag },
      },
    });
    const allArchives = variants.filter((it) => it.format === "archive");
    const deployable = input.artifactId
      ? allArchives.filter((it) => it.id === input.artifactId)
      : allArchives;
    const images = variants.filter((it) => it.format === "image");

    if (!deployable.length && images.length && !input.artifactId) {
      // Named rather than swallowed into "no artifact tagged": the tag exists,
      // and what it is is the whole answer.
      this.gate.assertDeployable({
        host,
        app: instance.app,
        tag: input.tag,
        images: images.map((it) => it.reference),
      });
    }

    // ⚠️ Pick the one this host can RUN rather than the first row. A project
    // with a `node` and a `workerd` build of one tag is the multi-variant model
    // working, and taking whichever came back first would deploy the wrong one
    // half the time.
    //
    // ⚠️ And only from `deployable`. An image row carries a real `runtime`, so
    // `acceptedRuntimes("bay")` being `["node", "bun"]` would happily select
    // Lore's own `node` IMAGE for a Bay deploy, which then fails downstream
    // with no useful message.
    //
    // ⚠️ Against every slice the archive carries, not its primary (#Q2462): a
    // `node,workerd` archive is ONE row whose `runtime` is `node`, and a
    // Cloudflare host deploys its workerd slice.
    //
    // When multiple archives are runnable (e.g. `node+workerd` and `bun` on a
    // Bay host), follow `accepted` preference order (`node` first) unless the
    // caller named `runtime` or `artifactId`, so adding a `bun` variant never
    // silently flips an existing Bay copy off `node`.
    const accepted = acceptedRuntimes(host.type);
    const available = [
      ...new Set(allArchives.flatMap((it) => ArtifactService.runtimesOf(it))),
    ];

    let artifact: Artifact | undefined;
    if (input.runtime) {
      if (!accepted.includes(input.runtime)) {
        this.gate.assertRuntime({
          host,
          app: instance.app,
          tag: input.tag,
          runtimes: [input.runtime],
          available,
        });
      }
      artifact =
        deployable.find((it) => it.runtime === input.runtime) ??
        deployable.find((it) =>
          ArtifactService.runtimesOf(it).includes(input.runtime as string),
        );
      if (!artifact && deployable.length > 0) {
        throw new BadRequestError(
          `${instance.app}@${input.tag} has no \`${input.runtime}\` build (available: ${available.join(", ")}).`,
        );
      }
    } else {
      artifact =
        accepted
          .map(
            (runtime) =>
              deployable.find((it) => it.runtime === runtime) ??
              deployable.find((it) =>
                ArtifactService.runtimesOf(it).includes(runtime),
              ),
          )
          .find((it) => it !== undefined) ?? deployable[0];
    }

    if (artifact) {
      // Last clause of the gate, and the only one that needed the artifact row.
      this.gate.assertRuntime({
        host,
        app: instance.app,
        tag: input.tag,
        runtimes: ArtifactService.runtimesOf(artifact),
        // Archive runtimes only, so this never reads "It has: node, node" and
        // never claims a `node` build for a tag whose only one is an image.
        available,
      });
    }

    if (!artifact) {
      // ⚠️ Refused rather than built. The tag is what decides whether a deploy
      // builds, and this entry point can only ever deploy stored bytes: CI
      // pushed `0.28.0` on Tuesday from a clean checkout, and promoting it on
      // Friday must not rebuild it from a different machine.
      throw new NotFoundError(
        `${instance.app} has no artifact tagged '${input.tag}'. Push one with \`lore artifacts push\`, or deploy a tag that exists.`,
      );
    }

    // ⚠️ Before the row, so a copy that cannot be given the sigil it asked for
    // is refused while the caller is still holding the request - rather than
    // failing inside a job, after an artifact has been fetched and unpacked.
    await this.maybeProvisionSigil(instance, artifact, input);

    // A machine pulls its work from its command queue (#Q5091): `run` below
    // only deploys to Cloudflare.
    if (host.kind === "machine") {
      return await this.queueOnMachine(instance, host, artifact, input);
    }

    return await this.rows.create({
      projectId: input.projectId,
      instanceId: instance.id,
      artifactId: artifact.id,
      app: artifact.app,
      tag: artifact.tag,
      sha256: artifact.sha256,
      ...ArtifactService.commitOf(artifact),
      status: "queued",
      createdBy: input.createdBy,
      // What the secret set carries for persona sign-in (#Q4596).
      personaMode: AppPersonaModeService.modeOf(instance),
      ...(input.reason
        ? {
            log: [
              {
                at: new Date(this.dateTime.nowMillis()).toISOString(),
                text: input.reason,
              },
            ],
          }
        : {}),
    });
  }

  /**
   * Whether Lore has no way to deploy this copy: no machine, no account, no
   * stack environment, and no stack whose service it is. Its runs are the
   * ones {@link record} is told of.
   */
  public async deployedOutside(instance: AppInstance): Promise<boolean> {
    return (
      !instance.machineId &&
      !instance.accountId &&
      !instance.stackEnvironmentId &&
      !(await this.stackDeploys.pairOf(instance))
    );
  }

  /**
   * Write down a deploy that happened outside Lore, already live (#Q6509): a
   * copy shipped by a script or another CI, which Lore only hears from. Its
   * row is what says which quests are live there, and so what lets an error
   * linked to one reopen or resolve.
   *
   * The caller asserts one thing, the commit, and the stored build has to
   * agree: the snapshot is the artifact's, never the caller's. Refused for a
   * copy Lore deploys itself, whose rows say what Lore did.
   */
  public async record(input: {
    projectId: number;
    instanceId: string;
    commitSha: string;
    tag: string;
    createdBy?: string;
  }): Promise<Deployment> {
    const instance = await this.instances.findOne({
      where: {
        id: { eq: input.instanceId },
        projectId: { eq: input.projectId },
      },
    });
    if (!instance) {
      throw new NotFoundError("No such deployed copy in this project.");
    }
    if (!(await this.deployedOutside(instance))) {
      throw new BadRequestError(
        `Lore deploys ${instance.app}/${instance.env} itself and records each run: only a copy deployed outside Lore is recorded by hand.`,
      );
    }
    const variants = await this.artifacts.findMany({
      where: {
        projectId: { eq: input.projectId },
        app: { eq: instance.app },
        tag: { eq: input.tag },
      },
    });
    if (variants.length === 0) {
      throw new NotFoundError(
        `${instance.app} has no artifact tagged '${input.tag}'. Push the build with \`lore artifacts push\`, then record its deploy.`,
      );
    }
    const commitSha = input.commitSha.toLowerCase();
    const built = variants.filter(
      (it) => it.commitSha?.toLowerCase() === commitSha,
    );
    // An archive first: it is the variant that knows whether its tree was
    // dirty.
    const artifact = built.find((it) => it.format === "archive") ?? built[0];
    if (!artifact) {
      const from = variants.find((it) => it.commitSha)?.commitSha;
      throw new BadRequestError(
        `${instance.app}@${input.tag} was built from ${from ? from.slice(0, 12) : "no known commit"}, not ${commitSha.slice(0, 12)}. Push the build that was deployed, then record it.`,
      );
    }
    const now = new Date(this.dateTime.nowMillis()).toISOString();
    return await this.rows.create({
      projectId: input.projectId,
      instanceId: instance.id,
      artifactId: artifact.id,
      app: artifact.app,
      tag: artifact.tag,
      sha256: artifact.sha256,
      ...ArtifactService.commitOf(artifact),
      status: "succeeded",
      startedAt: now,
      finishedAt: now,
      createdBy: input.createdBy,
      log: [{ at: now, text: "Deployed outside Lore, and recorded" }],
    });
  }

  /**
   * Deploy again the build the copy runs (#Q4615, #Q4603): an ordinary
   * deploy, through the gate and the queue like any other, of the artifact
   * of its latest succeeded deployment, so the secret set is opened again
   * (a new site gate credential, a new persona snapshot) on Cloudflare and on
   * a Bay alike. Not the version rollback, which keeps the old bindings.
   *
   * Refused, saying why, for a copy that never deployed or whose build is no
   * longer stored.
   */
  public async redeploy(input: {
    projectId: number;
    instanceId: string;
    reason: string;
    createdBy?: string;
  }): Promise<Deployment> {
    // A copy paired with a stack environment ships with it: the stack
    // environment's revision is deployed again.
    const instance = await this.instances.findOne({
      where: {
        id: { eq: input.instanceId },
        projectId: { eq: input.projectId },
      },
    });
    if (instance) {
      const paired = await this.stackDeploys.redeployPaired({
        instance,
        reason: input.reason,
        createdBy: input.createdBy,
      });
      if (paired) {
        return paired;
      }
    }
    const [last] = await this.rows.findMany({
      where: {
        instanceId: { eq: input.instanceId },
        projectId: { eq: input.projectId },
        status: { eq: "succeeded" },
      },
      orderBy: [{ column: "createdAt", direction: "desc" }],
      limit: 1,
    });
    if (!last) {
      throw new BadRequestError(
        "This copy has never deployed: the change takes effect at its first deploy.",
      );
    }
    const artifact = last.artifactId
      ? await this.artifacts.findById(last.artifactId)
      : undefined;
    if (!artifact || artifact.sha256 !== last.sha256) {
      throw new BadRequestError(
        `The build this copy runs (${last.app} ${last.tag}) is no longer stored, so it cannot be deployed again as it is. Deploy a tag from the Deploy tab instead.`,
      );
    }
    return await this.queue({
      projectId: input.projectId,
      instanceId: input.instanceId,
      tag: artifact.tag,
      artifactId: artifact.id,
      reason: input.reason,
      createdBy: input.createdBy,
    });
  }

  /**
   * Queue a copy's deploy as a `deploy` command for its Bay machine, and
   * write the row the Deploy tab follows.
   *
   * The row carries `commandId`: {@link run} leaves it alone, and
   * `StackDeployService.onCommandProgressed` moves it on every ack.
   */
  protected async queueOnMachine(
    instance: AppInstance,
    where: Extract<DeployTarget, { kind: "machine" }>,
    artifact: Artifact,
    input: {
      projectId: number;
      createdBy?: string;
      reason?: string;
      runtime?: string;
      replicas?: number;
    },
  ): Promise<Deployment> {
    const { fileId, size } = artifact;
    // The slice Bay runs, sent only when the deploy named one: a universal
    // archive (node, workerd, bun) runs node by its declared order, and Bay
    // takes `bun` only when told (#Q5007).
    const runtime: "node" | "bun" | undefined =
      input.runtime === "node" || input.runtime === "bun"
        ? input.runtime
        : undefined;
    if (!fileId || size === undefined) {
      throw new BadRequestError(
        `${artifact.app} ${artifact.tag} stores no packed build to send to '${where.slug}'. Push one with \`lore artifacts push\`.`,
      );
    }
    const name = await this.names.resolve(instance, where);
    const segment = this.names.projectSegmentOf(instance, name);
    const order = {
      kind: "deploy" as const,
      payload: {
        app: artifact.app,
        environment: instance.env,
        ...(segment ? { project: segment } : {}),
        artifact: { id: artifact.id, sha256: artifact.sha256, size },
        ...(runtime ? { runtime } : {}),
        // The copy's domains as set from Lore, sent on every deploy so Bay
        // converges on them; none set leaves Bay's own (#Q3796).
        ...(instance.domains?.length ? { domains: instance.domains } : {}),
        ...(input.replicas ? { replicas: input.replicas } : {}),
      },
    };
    // The deploy row is written before the frame is pushed (#Q5261): the
    // machine's pulls for this command are resolved from it.
    let created: Deployment | undefined;
    await this.onMachines.enqueue(where.machine, order, input.createdBy, {
      beforeSend: async (command) => {
        created = await this.rows.create({
          projectId: input.projectId,
          instanceId: instance.id,
          artifactId: artifact.id,
          app: artifact.app,
          tag: artifact.tag,
          sha256: artifact.sha256,
          ...ArtifactService.commitOf(artifact),
          status: "queued",
          commandId: command.id,
          personaMode: AppPersonaModeService.modeOf(instance),
          createdBy: input.createdBy,
          log: [
            ...(input.reason
              ? [
                  {
                    at: new Date(this.dateTime.nowMillis()).toISOString(),
                    text: input.reason,
                  },
                ]
              : []),
            {
              at: new Date(this.dateTime.nowMillis()).toISOString(),
              text: `Queued on ${where.slug}`,
            },
          ],
        });
      },
    });
    return created as Deployment;
  }

  /**
   * How many deploys this replica is running right now.
   *
   * ⚠️ **In-memory, and per replica, which is the honest scope.** The bound it
   * enforces is per-replica memory, and memory is per process: a counter in
   * the database would be globally correct about a number that has no global
   * meaning, and would cost a write on both sides of every run to enforce it.
   *
   * A deploy that outlives its process is not double-counted either, because
   * the counter goes with it.
   */
  protected running = 0;

  /**
   * Run one queued deployment to a terminal state, or answer that this replica
   * has no slot for it.
   *
   * ⚠️ **Every exit that starts is terminal.** A row left `running` is a
   * deploy the UI follows forever and the operator cannot retry, so the catch
   * is not optional: it is the only thing that guarantees the row moves.
   *
   * @returns `"busy"` when this replica is already running its cap, having
   * touched nothing: no gate, no secret opened, no write. The row is still
   * `queued` and waiting is the caller's to arrange. `"done"` once the row is
   * terminal.
   */
  public async run(row: Deployment): Promise<"done" | "busy"> {
    // A row riding on a host command runs on the machine, and follows
    // that command's acks; there is nothing for this runner to do.
    if (row.commandId) {
      return "done";
    }
    const cap = await this.limits.concurrency();
    if (this.running >= cap) {
      // ⚠️ Turned away, not silently interleaved. A deploy holds an unpacked
      // artifact and its modules in memory against a ceiling shared with
      // everything else Lore is doing, so letting a third one in is an OOM
      // that takes the other two with it.
      //
      // ⚠️ Answered, NOT thrown. `deploys.run` retries only a database that
      // did not answer (#Q3551), so a throw here was the end of the
      // execution: the row sat `queued` until the sweep failed it as
      // "stopped reporting". `DeployJobs.runDeploy` reschedules on this
      // answer instead, which is what makes the cap a queue rather than a
      // loss.
      return "busy";
    }

    this.running++;
    try {
      // ⚠️ **"Started" the moment the slot is taken** (#Q3387), before the
      // gate, the artifact read, the name and the secrets: that pre-work used
      // to be counted as queue wait, so the log blamed the queue for Lore's
      // own work. The runner's own `started` is then a no-op.
      await this.registry.started(row.id);
      const instance = await this.instances.findById(row.instanceId);
      if (!instance) {
        throw new BadRequestError(
          "The deployed copy this run was for is gone.",
        );
      }

      // ⚠️ **The gate, and every refusal in it, before any side effect.** One
      // owner: #1205's `DeployGate`. The host comes back FROM it rather than
      // being resolved a second way, so nothing here can pass the gate and then
      // deploy somewhere else.
      const host = await this.gate.assert(instance);
      if (host.type !== "cloudflare") {
        throw new BadRequestError(
          `'${host.slug}' (${host.type}) does not run a Workers deploy.`,
        );
      }

      // ⚠️ `format: archive` here too, and not only at queue time. This looks
      // the row up on `sha256` alone, and an image's `sha256` is its index
      // digest - a different value from any tarball's - so a collision is not
      // the risk. The risk is the shape: this row is about to be handed to
      // `DeployRunner`, which fetches `artifact.fileId`, and an image has
      // none. Constraining the lookup means the miss below fires with its own
      // message rather than a null dereference two calls later.
      const artifact = await this.artifacts.findOne({
        where: {
          projectId: { eq: row.projectId },
          sha256: { eq: row.sha256 },
          format: { eq: "archive" },
        },
      });
      if (artifact) {
        // ⚠️ Again here, not only at queue time. A row can sit queued while its
        // instance is pointed at a different host, and a `node` build reaching
        // a Cloudflare Worker is a broken deploy after an upload rather than a
        // refusal before one.
        this.gate.assertRuntime({
          host,
          app: row.app,
          tag: row.tag,
          runtimes: ArtifactService.runtimesOf(artifact),
          available: ArtifactService.runtimesOf(artifact),
        });
      }
      if (!artifact) {
        // The snapshot says what should ship and the bytes are gone - which is
        // what replacing `latest` does. Refusing names the fact rather than
        // deploying whatever now wears the tag.
        throw new NotFoundError(
          `The bytes this deployment names (${row.sha256.slice(0, 12)}) are no longer stored. Push ${row.app} ${row.tag} again.`,
        );
      }

      // Stored before the run, and read back on every deploy after: see
      // `ResourceNameService` for why a rename must not move it.
      const name = await this.names.resolve(instance, host);

      // ⚠️ A wedged deploy that holds a `$job` execution open forever is worse
      // than a failed one: the row stays `running`, the UI follows it, and the
      // operator cannot retry. The race is what makes the timeout terminal -
      // the run itself has no cancellation point to check.
      const result = await this.withTimeout(
        row,
        this.runner.run({
          artifact,
          name,
          env: instance.env,
          domain: instance.url ? new URL(instance.url).host : undefined,
          deploymentId: row.id,
          known: this.knownResourcesOf(instance.resources),
          // ⚠️ Opened at the last possible moment, and NOT before the gate:
          // a run that is going to be refused must not decrypt anything.
          // `open` refuses the whole deploy if any row fails to open, because
          // a Worker shipped without one of its variables boots half
          // configured and fails as whatever that variable was holding
          // together.
          secrets: await this.openSecrets(instance, name),
          credential: await this.gate.cloudflareCredential(host),
        }),
      );

      // ⚠️ After the run and never before it: this records what the host now
      // HOLDS, and a deploy that failed halfway may have created some of it.
      // The write is best-effort for the same reason - a copy that is live must
      // not be reported as failed because a bookkeeping update did not land.
      await this.recordResources(instance.id, result.resources);
    } catch (error) {
      // `DeployRunner` already marks its own failures; this catches everything
      // that happens before it starts, and marking twice is harmless because
      // the second write lands on a row that is already terminal.
      const message = error instanceof Error ? error.message : String(error);
      await this.registry.failed(row.id, message);
      throw error instanceof AlephaError
        ? error
        : new AlephaError(`Deploy failed: ${message}`);
    } finally {
      this.running--;
    }
    return "done";
  }

  /**
   * The runs of one deployed copy, newest first.
   */
  public async list(
    projectId: number,
    instanceId: string,
    limit = 20,
  ): Promise<Deployment[]> {
    return await this.rows.findMany({
      where: {
        projectId: { eq: projectId },
        instanceId: { eq: instanceId },
      },
      orderBy: [{ column: "createdAt", direction: "desc" }],
      limit,
    });
  }

  /**
   * Remember what the host now holds for this copy.
   *
   * ⚠️ **This is the only record there will ever be.** The names are derived
   * from `(project, env)` and so are reproducible, but a host is LENT: the
   * account holds resources Lore never created, and a teardown that recomputed
   * a name would be willing to delete one of them. What Lore may remove is
   * exactly what it can show it made.
   *
   * Best-effort, and deliberately so: the deploy has already succeeded by the
   * time this runs, and reporting a live copy as failed because a bookkeeping
   * write did not land would be the worse error. The cost of losing it is that
   * a later teardown refuses rather than guessing.
   */
  protected async recordResources(
    instanceId: string,
    resources: Record<string, unknown> | undefined,
  ): Promise<void> {
    if (!resources || Object.keys(resources).length === 0) {
      return;
    }
    try {
      // Merged, never replaced (#Q3509): a copy that moves from D1 to
      // Postgres keeps its D1 named (still purgeable, and reused if it moves
      // back), and one that moves back keeps its Hyperdrive config named
      // until teardown. A key this deploy wrote wins over the one before.
      const current = await this.instances.findById(instanceId);
      let previous: Record<string, unknown> = {};
      try {
        const parsed = current?.resources
          ? (JSON.parse(current.resources) as unknown)
          : undefined;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          previous = parsed as Record<string, unknown>;
        }
      } catch {
        // An unreadable record is replaced, as before.
      }
      await this.instances.updateById(instanceId, {
        resources: JSON.stringify({ ...previous, ...resources }),
      });
    } catch (error) {
      this.log.warn("Could not record what this deploy provisioned", {
        instanceId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Give this copy a sigil when the build it is about to run asks for one.
   *
   * ## The build's own declaration is the trigger
   *
   * An app that bundles the reporting module declares `SIGIL_KEY` through
   * `$env`, and `alepha build` writes every declared key into the manifest -
   * which the registry read out of the tarball at push and stored. So "does
   * this build report to Lore" is a question the artifact already answers, and
   * asking an operator to answer it again with a flag is how copies end up
   * deployed with telemetry silently off.
   *
   * ⚠️ **An absent manifest means UNKNOWN, so it mints nothing.** Every
   * artifact pushed before that column existed has none, and reading absence
   * as "declares nothing" is right here only because this method exists to ADD
   * behaviour: the worst a null does is leave a copy as it would have been.
   *
   * ## Three states, and the failure modes differ
   *
   * `false` mints nothing, for a copy that should stay quiet. `true` is the
   * operator overriding the build, and it is allowed to FAIL the deploy: they
   * asked for something Lore cannot always do, and the refusal has to reach
   * them. Absent is the automatic path, which never throws - a copy whose
   * sigil is managed by hand must not stop deploying because Lore could not
   * store a key it was never asked to store.
   */
  protected async maybeProvisionSigil(
    instance: AppInstance,
    artifact: Artifact,
    input: { sigil?: boolean; createdBy?: string },
  ): Promise<void> {
    if (input.sigil === false) {
      return;
    }

    if (input.sigil === true) {
      await this.apps.provisionSigil(
        instance,
        input.createdBy ? { createdBy: input.createdBy } : {},
      );
      return;
    }

    // Automatic from here down: nothing below may throw.
    if (instance.sigilId || !this.declaresSigil(artifact)) {
      return;
    }

    try {
      await this.apps.provisionSigil(
        instance,
        input.createdBy ? { createdBy: input.createdBy } : {},
      );
    } catch (error) {
      // A deploy that would otherwise have shipped must not be lost to this.
      // The copy simply runs without reporting, which is the state it was
      // already in.
      this.log.warn(
        `Could not mint a sigil for ${instance.app}/${instance.env}; deploying without one`,
        { error: error instanceof Error ? error.message : String(error) },
      );
    }
  }

  /**
   * Whether this build declares the variable the reporting module reads.
   *
   * ⚠️ Defensive on every step. The column holds whatever a past push stored
   * under a `.loose()` schema, so it may be absent, may not parse, and may not
   * have the shape this expects - and none of those is a reason to fail a
   * deploy. Anything unreadable is "does not declare", which mints nothing.
   */
  protected declaresSigil(artifact: Artifact): boolean {
    if (!artifact.manifest) {
      return false;
    }
    try {
      // `secrets` since manifest v2 (#Q2465): `SIGIL_KEY` is a secret, and a
      // build that declassified it lists it under `variables` instead.
      const parsed = JSON.parse(artifact.manifest) as {
        secrets?: unknown;
        variables?: unknown;
      };
      return [parsed.secrets, parsed.variables].some(
        (list) =>
          Array.isArray(list) &&
          list.some(
            (entry: { name?: unknown }) => entry?.name === AppService.SIGIL_KEY,
          ),
      );
    } catch {
      return false;
    }
  }

  /**
   * The copy's variables, filling in the ones no operator should have to.
   *
   * ⚠️ **Before `open`, and only ever adding what is missing.** Every Alepha
   * app refuses to boot in production without `APP_SECRET`, and that refusal
   * lands AFTER D1 and R2 are provisioned and the migrations are applied - so
   * a copy nobody set one on deployed "successfully" and then answered 500,
   * five layers from the cause. `ensureGenerated` writes the row once and
   * leaves an existing value alone, so an operator who set their own keeps it.
   *
   * {@link APP_NAME} is filled the same way, on every deploy that finds none.
   */
  protected async openSecrets(
    instance: AppInstance,
    name: string,
  ): Promise<Record<string, string>> {
    await this.secrets.ensureGenerated(instance.id);
    await this.secrets.ensureDefault(instance.id, DeployService.APP_NAME, name);
    await this.ensureSigilSink(instance);
    return await this.secrets.open(instance.id);
  }

  /**
   * `SIGIL_SINK` for a copy that reports and names no sink (#Q4778): this
   * Lore's `PUBLIC_URL`, so a copy reports to the Lore that deploys it rather
   * than to the reporting package's default sink. Written once, like {@link APP_NAME}; a sink an operator set is kept.
   */
  protected async ensureSigilSink(instance: AppInstance): Promise<void> {
    const sink = this.apps.sinkUrl();
    if (!sink) {
      if (
        instance.sigilId &&
        !(await this.secrets.has(instance.id, AppService.SIGIL_SINK))
      ) {
        this.log.warn(
          `${instance.app} reports to a sigil but has no SIGIL_SINK, and this Lore has no PUBLIC_URL to give it: set PUBLIC_URL, or SIGIL_SINK on the copy, or it sends nothing`,
        );
      }
      return;
    }
    const reports =
      !!instance.sigilId ||
      (await this.secrets.has(instance.id, AppService.SIGIL_KEY));
    if (!reports) {
      return;
    }
    await this.secrets.ensureDefault(instance.id, AppService.SIGIL_SINK, sink);
  }

  /**
   * The name a copy is given when it has none: its Worker name,
   * `<project>-<app>-<env>`, so it reads the same in its own logs, in the
   * Cloudflare dashboard and in Lore. Bay gives its instances `<app>-<env>`
   * the same way.
   *
   * ## ⚠️ A default, and stored
   *
   * `APP_NAME` is more than a log label: it prefixes the session cookie, the
   * cache keys, and the copy's bucket keys when `S3_KEY_PREFIX` is unset. So it
   * is durable state, like `APP_SECRET`: written once and read on every deploy
   * after, never recomputed. A value on the Environment tab wins, and so does
   * one the app declares in code, which the framework keeps over anything the
   * environment says.
   *
   * ## Given to every copy that has none, not only a new one (#Q2644)
   *
   * Since Alepha 0.32.0 a copy with no `APP_NAME` is prefixed anyway, with its
   * build name, so leaving an older copy unnamed protects none of its files
   * and only makes its environments share one cookie, cache and bucket
   * namespace. Naming it moves that namespace once: a sign-out, and files
   * stored under the build-name prefix stay there, unread.
   */
  public static readonly APP_NAME = "APP_NAME";

  /**
   * The run, or a refusal once it has taken too long.
   *
   * ⚠️ The deploy is NOT cancelled - nothing in a fetch chain offers a
   * cancellation point this could reach, and abandoning a half-uploaded Worker
   * mid-flight would be worse than letting it finish. What the timeout
   * guarantees is that the ROW reaches a terminal state, which is what stops
   * the UI following a deploy forever.
   */
  /**
   * The D1 and KV ids the copy's last deploy recorded, for `provision` to
   * check by id instead of listing the host's account (#Q3386).
   *
   * Only a hint: anything unreadable answers nothing, and the provision
   * client verifies every id it is given against Cloudflare.
   */
  protected knownResourcesOf(
    resources: string | undefined,
  ): DeployRequest["known"] {
    if (!resources) return {};
    try {
      const parsed = JSON.parse(resources) as Record<string, unknown>;
      const pick = (value: unknown) =>
        value &&
        typeof value === "object" &&
        typeof (value as { name?: unknown }).name === "string" &&
        typeof (value as { id?: unknown }).id === "string"
          ? (value as { name: string; id: string })
          : undefined;
      return {
        d1: pick(parsed.d1),
        kv: pick(parsed.kv),
        hyperdrive: pick(parsed.hyperdrive),
      };
    } catch {
      return {};
    }
  }

  protected async withTimeout<T>(
    row: Deployment,
    work: Promise<T>,
  ): Promise<T> {
    const ms = await this.limits.timeoutMs();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        work,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () =>
              reject(
                new AlephaError(
                  `This deploy took longer than ${Math.round(ms / 1000)}s and was abandoned. It may still be running at Cloudflare; check the Worker before retrying.`,
                ),
              ),
            ms,
          );
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * One run, scoped to the project that may read it.
   *
   * ⚠️ The `projectId` filter is the cross-project guard, not decoration: a
   * deployment id is a uuid a caller supplies, and the gate on the path param
   * has already passed by the time this runs.
   */
  public async find(
    projectId: number,
    deploymentId: string,
  ): Promise<Deployment | undefined> {
    return await this.rows.findOne({
      where: { projectId: { eq: projectId }, id: { eq: deploymentId } },
    });
  }

  /**
   * Kept beside {@link list} so a reader of one finds the other: what the
   * artifact registry calls a build, this table calls a run of it.
   */
  public static readonly ARTIFACT_BUCKET = ArtifactService.BUCKET;
}
