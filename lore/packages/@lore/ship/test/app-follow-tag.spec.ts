import {
  MachineCommandService,
  ProjectEventCatalog,
  projectEvents,
} from "@lore/core/api";
import { createTestMemberByProjectId } from "@lore/core/testing";
import type { Alepha } from "alepha";
import { $repository } from "alepha/orm";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  AppController,
  AppFollowService,
  ArtifactController,
} from "../src/api/index.ts";
import { packedArtifact } from "../src/testing/index.ts";
import {
  bootStackSpec,
  createInstance,
  lentMachine,
  newUser,
  stackWorld,
  type StackWorld,
} from "./support/stackWorld.ts";

class EventRows {
  events = $repository(projectEvents);
}

/**
 * A copy follows a tag (#Q5853): a new build pushed under it owes the copy
 * one deploy of the tag, queued by the minute job through the normal deploy
 * run, as the member who pushed it; never behind a deploy queued or
 * running, never twice for a burst, and dropped by turning it off.
 */
describe("an instance following a tag", () => {
  let alepha: Alepha;

  beforeEach(async () => {
    alepha = await bootStackSpec((a) => a.with(EventRows));
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const pair = (w: StackWorld) => ({
    projectId: w.project.id,
    app: "shop",
    env: "production",
  });

  const update = (w: StackWorld, body: Record<string, unknown>) =>
    alepha
      .inject(AppController)
      .updateApp.fetch({ params: pair(w), body }, { user: w.user });

  const push = async (
    w: StackWorld,
    user: { id: string; roles: string[] },
    filler: string,
    runtime = "node",
  ) =>
    (
      await alepha.inject(ArtifactController).pushArtifact.fetch(
        {
          params: { projectId: w.project.id },
          body: {
            app: "shop",
            tag: "latest",
            commitSha: "abcdef1234567",
            file: await packedArtifact({
              manifest: { runtimes: [{ runtime }] },
              filler,
            }),
          },
        },
        { user },
      )
    ).data;

  /**
   * A copy on a lent machine, following `latest`: its deploys stay `queued`
   * until the machine acknowledges their command.
   */
  const arrange = async () => {
    const w = await stackWorld(alepha);
    const box = await lentMachine(w);
    const instance = await createInstance(alepha, w, "shop", "production");
    await update(w, { machineId: box.id, followTag: "latest" });
    return { w, box, instance };
  };

  const copyOf = (a: Awaited<ReturnType<typeof arrange>>) =>
    a.w.rows.instances.getById(a.instance.id);

  const deploysOf = (a: Awaited<ReturnType<typeof arrange>>) =>
    a.w.rows.deployments.findMany({
      where: { instanceId: { eq: a.instance.id } },
      orderBy: { column: "createdAt", direction: "asc" },
    });

  const runDue = () => alepha.inject(AppFollowService).runDue();

  const ack = async (
    a: Awaited<ReturnType<typeof arrange>>,
    commandId: string,
  ) =>
    await alepha.inject(MachineCommandService).ack(a.box.id, {
      id: commandId,
      status: "done",
    } as never);

  it("records artifact.pushed in the catalog and on a push of new bytes, never for the same bytes again", async ({
    expect,
  }) => {
    const catalog = alepha.inject(ProjectEventCatalog).get("artifact.pushed");
    expect(catalog).toMatchObject({
      resource: "apps",
      subject: "artifact",
      fields: {
        app: "text",
        tag: "text",
        runtime: "text",
        commit: "text",
        pushed_by: "member",
      },
      filter: { field: "app", resource: "app" },
    });

    const a = await arrange();
    const pushed = await push(a.w, a.w.user, "one");
    await push(a.w, a.w.user, "one");

    const recorded = await alepha.inject(EventRows).events.findMany({
      where: {
        projectId: { eq: a.w.project.id },
        name: { eq: "artifact.pushed" },
      },
    });
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      subjectId: pushed.artifact.id,
      actorId: a.w.user.id,
      fields: {
        app: "shop",
        tag: "latest",
        runtime: "node",
        commit: "abcdef1234567",
        pushed_by: a.w.user.id,
      },
    });
  });

  it("owes a matching push one deploy of the tag, queued through the normal deploy as the pusher, even on a copy never deployed", async ({
    expect,
  }) => {
    const a = await arrange();
    const pushed = await push(a.w, a.w.user, "one");

    const owed = await copyOf(a);
    expect(owed.followDueAt).toBeTruthy();
    expect(owed.followBy).toBe(a.w.user.id);

    expect(await runDue()).toBe(1);
    const [deploy] = await deploysOf(a);
    expect(deploy).toMatchObject({
      tag: "latest",
      sha256: pushed.artifact.sha256,
      status: "queued",
      createdBy: a.w.user.id,
    });
    expect(deploy.log[0]?.text).toBe("Follows latest: a new build was pushed");
    expect((await copyOf(a)).followDueAt ?? null).toBeNull();

    // Claimed: a second tick queues nothing more.
    expect(await runDue()).toBe(0);
    expect(await deploysOf(a)).toHaveLength(1);
  });

  it("waits for a queued or running deploy, and a burst of pushes gives one deploy of the newest bytes", async ({
    expect,
  }) => {
    const a = await arrange();
    await push(a.w, a.w.user, "one");
    await runDue();
    const [first] = await deploysOf(a);
    expect(first.status).toBe("queued");

    // Two pushes while the first deploy is still queued: one owed deploy.
    await push(a.w, a.w.user, "two");
    const owedAt = (await copyOf(a)).followDueAt;
    expect(await runDue()).toBe(0);
    const newest = await push(a.w, a.w.user, "three");
    expect((await copyOf(a)).followDueAt).toBe(owedAt);
    expect(await runDue()).toBe(0);
    expect(await deploysOf(a)).toHaveLength(1);

    // The first one ends: the owed one goes, with the newest bytes.
    await ack(a, first.commandId as string);
    expect((await a.w.rows.deployments.getById(first.id)).status).toBe(
      "succeeded",
    );
    expect(await runDue()).toBe(1);
    const all = await deploysOf(a);
    expect(all).toHaveLength(2);
    expect(all[1]).toMatchObject({
      tag: "latest",
      sha256: newest.artifact.sha256,
    });
    expect(await runDue()).toBe(0);
  });

  it("owes nothing for a build of a runtime the copy does not run", async ({
    expect,
  }) => {
    const a = await arrange();
    await push(a.w, a.w.user, "one");
    await runDue();
    const [first] = await deploysOf(a);
    await ack(a, first.commandId as string);

    await push(a.w, a.w.user, "bun", "bun");
    expect((await copyOf(a)).followDueAt ?? null).toBeNull();
    expect(await runDue()).toBe(0);
  });

  it("blocks the owed deploy, with its reason on the copy, when the pusher may not deploy", async ({
    expect,
  }) => {
    const a = await arrange();
    const pusher = await newUser(alepha);
    await createTestMemberByProjectId(alepha, a.w.project.id, pusher.id, {
      rank: "member",
    });
    await push(a.w, pusher, "one");

    expect(await runDue()).toBe(0);
    expect(await deploysOf(a)).toEqual([]);
    const copy = await copyOf(a);
    expect(copy.followDueAt ?? null).toBeNull();
    expect(copy.followError).toContain("deploy:manage");

    const shown = await alepha
      .inject(AppController)
      .getApp.fetch({ params: pair(a.w) }, { user: a.w.user });
    expect(shown.data.followError).toContain("deploy:manage");

    // The next push by someone who may deploy clears it, and deploys.
    await push(a.w, a.w.user, "two");
    expect((await copyOf(a)).followError ?? null).toBeNull();
    expect(await runDue()).toBe(1);
  });

  it("turning Follows tag off drops the owed deploy and leaves an owed environment redeploy alone", async ({
    expect,
  }) => {
    const a = await arrange();
    const redeployDueAt = new Date(Date.UTC(2030, 0, 1)).toISOString();
    await a.w.rows.instances.updateById(a.instance.id, {
      redeployDueAt,
      redeployReason: "protection changed",
    });
    await push(a.w, a.w.user, "one");
    expect((await copyOf(a)).followDueAt).toBeTruthy();
    expect((await copyOf(a)).redeployDueAt).toBe(redeployDueAt);

    const off = await update(a.w, { followTag: null });
    expect(off.data.followTag).toBeUndefined();
    const copy = await copyOf(a);
    expect(copy.followDueAt ?? null).toBeNull();
    expect(copy.followBy ?? null).toBeNull();
    expect(copy.redeployDueAt).toBe(redeployDueAt);

    expect(await runDue()).toBe(0);
    expect(await deploysOf(a)).toEqual([]);

    // Off, a push owes nothing.
    await push(a.w, a.w.user, "two");
    expect((await copyOf(a)).followDueAt ?? null).toBeNull();
  });

  it("refuses a tag that is not one", async ({ expect }) => {
    const a = await arrange();
    await expect(update(a.w, { followTag: "not a tag" })).rejects.toThrow(
      "is not a tag",
    );
  });
});

/**
 * A push landing while the owed deploy is being queued (#Q5853): it owes the
 * next deploy, as its own pusher, and is never wiped by the one queued.
 */
class RacingFollow extends AppFollowService {
  public during?: () => Promise<void>;

  protected override async start(
    row: Parameters<AppFollowService["start"]>[0],
  ): Promise<void> {
    await super.start(row);
    const during = this.during;
    this.during = undefined;
    await during?.();
  }
}

describe("an instance following a tag, a push racing the queue", () => {
  let alepha: Alepha;

  beforeEach(async () => {
    alepha = await bootStackSpec((a) =>
      a.with({ provide: AppFollowService, use: RacingFollow }),
    );
  });

  afterEach(async () => {
    await alepha.stop();
  });

  it("keeps the push that came while the deploy was queued, owed as its pusher", async ({
    expect,
  }) => {
    const w = await stackWorld(alepha);
    const box = await lentMachine(w);
    const instance = await createInstance(alepha, w, "shop", "production");
    await alepha.inject(AppController).updateApp.fetch(
      {
        params: { projectId: w.project.id, app: "shop", env: "production" },
        body: { machineId: box.id, followTag: "latest" },
      },
      { user: w.user },
    );
    const push = async (filler: string) =>
      await alepha.inject(ArtifactController).pushArtifact.fetch(
        {
          params: { projectId: w.project.id },
          body: {
            app: "shop",
            tag: "latest",
            file: await packedArtifact({
              manifest: { runtimes: [{ runtime: "node" }] },
              filler,
            }),
          },
        },
        { user: w.user },
      );
    await push("one");
    const follow = alepha.inject(AppFollowService) as RacingFollow;
    follow.during = async () => {
      await push("two");
    };
    expect(await follow.runDue()).toBe(1);
    const copy = await w.rows.instances.getById(instance.id);
    expect(copy.followDueAt).toBeTruthy();
    expect(copy.followBy).toBe(w.user.id);
    expect(copy.followError ?? null).toBeNull();
  });
});
