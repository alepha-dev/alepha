import { ProjectCapabilityController } from "@lore/core/api";
import {
  accountProjects,
  accounts,
  machineProjects,
  machines,
} from "@lore/core/schemas";
import { PersonaController } from "@lore/plan-requirements/api";
import {
  AppController,
  AppRedeployService,
  AppSecretService,
} from "@lore/ship/api";
import { appInstances, artifacts, deployments } from "@lore/ship/schemas";
import { DateTimeProvider } from "alepha/datetime";
import { $repository } from "alepha/orm";
import { CronProvider } from "alepha/scheduler";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type RequirementsProject,
  requirementsProject,
} from "./fixtures/requirementsProject.ts";

class Rows {
  public readonly copies = $repository(appInstances);
  public readonly artifacts = $repository(artifacts);
  public readonly deployments = $repository(deployments);
  public readonly machines = $repository(machines);
  public readonly loans = $repository(machineProjects);
  public readonly accounts = $repository(accounts);
  public readonly accountLoans = $repository(accountProjects);
}

/**
 * A copy is redeployed when its environment changes (#Q4603): its personas
 * (public demo), its persona mode, its protection. Debounced, an ordinary
 * deploy of the build it runs, never behind a pending one, blocked with the
 * reason.
 */
describe("redeploy on edit", () => {
  let ctx: RequirementsProject;

  beforeEach(async () => {
    ctx = await requirementsProject({
      probes: [Rows],
      env: { APP_SECRET: "a-strong-and-unique-app-secret-for-tests" },
    });
    await ctx.alepha.inject(ProjectCapabilityController).setCapability.fetch(
      {
        params: { projectId: ctx.projectId, key: "ship" },
        body: { enabled: true, options: { track: true, deploy: true } },
      },
      ctx.as(ctx.owner),
    );
    // `later` runs what is due itself. The `apps.redeploy` cron that a travel
    // fires ran beside it and could win the claim: `runDue` then queued
    // nothing, and the spec read the deployments before that background run
    // had queued its own (a loaded Postgres in Nightly).
    ctx.alepha.inject(CronProvider).abort("apps.redeploy");
  });

  afterEach(async () => {
    await ctx.alepha.stop();
  });

  const rows = () => ctx.alepha.inject(Rows);

  /**
   * `shop/staging` on a lent Bay machine (or a Cloudflare account), deployed
   * once with a stored build.
   */
  const deployedCopy = async (
    mode: "agents" | "public" | "off" = "public",
    on: "bay" | "cloudflare" = "bay",
  ) => {
    const copy = (
      await ctx.alepha.inject(AppController).createApp.fetch(
        {
          params: { projectId: ctx.projectId },
          body: { app: "shop", env: "staging" },
        },
        ctx.as(ctx.owner),
      )
    ).data;
    const slug = `${on}-${crypto.randomUUID().slice(0, 6)}`;
    if (on === "bay") {
      const machine = await rows().machines.create({
        projectId: ctx.projectId,
        slug,
        config: { apps: { enabled: true } },
      });
      await rows().loans.create({
        machineId: machine.id,
        projectId: ctx.projectId,
      });
      await rows().copies.updateById(copy.id, { machineId: machine.id });
    } else {
      // The row, directly: nothing here opens the sealed token.
      const account = await rows().accounts.create({
        projectId: ctx.projectId,
        name: slug,
        provider: "cloudflare",
        capabilities: ["deploy"],
        config: { accountId: "0123456789abcdef0123456789abcdef" },
        secret: "sealed",
      });
      await rows().accountLoans.create({
        accountId: account.id,
        projectId: ctx.projectId,
      });
      await rows().copies.updateById(copy.id, { accountId: account.id });
    }
    const artifact = await rows().artifacts.create({
      projectId: ctx.projectId,
      app: "shop",
      tag: "1.0.0",
      runtime: on === "cloudflare" ? "workerd" : "node",
      format: "archive",
      sha256: "a".repeat(64),
      size: 10,
      fileId: crypto.randomUUID(),
    } as never);
    await rows().deployments.create({
      projectId: ctx.projectId,
      instanceId: copy.id,
      artifactId: artifact.id,
      app: "shop",
      tag: "1.0.0",
      sha256: "a".repeat(64),
      status: "succeeded",
    });
    if (mode !== "off") {
      await ctx.alepha.inject(AppController).updateApp.fetch(
        {
          params: { projectId: ctx.projectId, app: "shop", env: "staging" },
          body: { personaMode: mode },
        },
        ctx.as(ctx.owner),
      );
    }
    return copy;
  };

  const persona = (body: Record<string, unknown>) =>
    ctx.alepha.inject(PersonaController).createPersona.fetch(
      {
        params: { projectId: ctx.projectId },
        body: {
          environmentApp: "shop",
          environmentEnv: "staging",
          ...body,
        } as never,
      },
      ctx.as(ctx.owner),
    );

  const queued = async (instanceId: string) =>
    (
      await rows().deployments.findMany({
        where: { instanceId: { eq: instanceId }, status: { eq: "queued" } },
      })
    ).map((it) => it.log[0]?.text);

  /**
   * Move the clock, then run what is due, here and only here: the cron is
   * stopped in `beforeEach`.
   */
  const later = async (seconds: number) => {
    await ctx.alepha.inject(DateTimeProvider).travel(seconds, "seconds");
    await ctx.alepha.inject(AppRedeployService).runDue();
  };

  it("redeploys a public demo copy a minute after its personas change, once for a burst", async ({
    expect,
  }) => {
    const copy = await deployedCopy("public");
    // The mode change itself is owed: run it first.
    await later(61);
    await rows().deployments.updateMany(
      { instanceId: { eq: copy.id } },
      { status: "succeeded" },
    );

    await persona({ name: "Léa" });
    await later(30);
    await persona({ name: "Paul" });
    await later(30);
    // Still within a minute of the last edit.
    expect(await queued(copy.id)).toEqual([]);

    await later(31);
    expect(await queued(copy.id)).toEqual(["personas updated"]);
    const snapshot = JSON.parse(
      (await ctx.alepha.inject(AppSecretService).open(copy.id)).LORE_PERSONAS!,
    );
    expect(snapshot.personas.map((it: { name: string }) => it.name)).toEqual([
      "Léa",
      "Paul",
    ]);
  });

  it("leaves an agents-only copy alone on a persona edit", async ({
    expect,
  }) => {
    const copy = await deployedCopy("agents");
    await later(61);
    await rows().deployments.updateMany(
      { instanceId: { eq: copy.id } },
      { status: "succeeded" },
    );
    await persona({ name: "Léa" });
    await later(61);
    expect(await queued(copy.id)).toEqual([]);
  });

  it("redeploys on a mode change and a protection change, with the reason in the history", async ({
    expect,
  }) => {
    const copy = await deployedCopy("off");
    await ctx.alepha.inject(AppController).updateApp.fetch(
      {
        params: { projectId: ctx.projectId, app: "shop", env: "staging" },
        body: { personaMode: "agents" },
      },
      ctx.as(ctx.owner),
    );
    await ctx.alepha.inject(AppController).protectApp.fetch(
      {
        params: { projectId: ctx.projectId, app: "shop", env: "staging" },
        body: {},
      },
      ctx.as(ctx.owner),
    );
    await later(61);
    expect(await queued(copy.id)).toEqual([
      "persona mode changed, protection changed",
    ]);
  });

  it("waits behind a pending deploy, then redeploys, since a deploy carries what it was queued with", async ({
    expect,
  }) => {
    const copy = await deployedCopy("public");
    await later(61);
    // The mode change's redeploy is still queued when a persona is edited.
    await persona({ name: "Léa" });
    await later(61);
    expect(await queued(copy.id)).toEqual(["persona mode changed"]);
    expect((await rows().copies.findById(copy.id))?.redeployDueAt).toBeTruthy();

    // Once it ran, the persona change goes out on its own deploy.
    await rows().deployments.updateMany(
      { instanceId: { eq: copy.id } },
      { status: "succeeded" },
    );
    await later(61);
    expect(await queued(copy.id)).toEqual(["personas updated"]);
  });

  it("blocks the redeploy over the snapshot's cap, and shows why on the persona", async ({
    expect,
  }) => {
    const copy = await deployedCopy("public");
    await later(61);
    await rows().deployments.updateMany(
      { instanceId: { eq: copy.id } },
      { status: "succeeded" },
    );
    const attributes = Object.fromEntries(
      Array.from({ length: 10 }, (_, i) => [`key${i}`, "v".repeat(200)]),
    );
    for (let i = 0; i < 4; i++) {
      await persona({ name: `Persona ${i}`, attributes });
    }
    await later(61);
    expect(await queued(copy.id)).toEqual([]);
    const read = (
      await ctx.alepha
        .inject(PersonaController)
        .getPersonaByNumber.fetch(
          { params: { projectId: ctx.projectId, number: 1 } },
          ctx.as(ctx.owner),
        )
    ).data;
    expect(read.redeployBlocked).toMatch(/4 personas are bound/);
    expect((await rows().copies.findById(copy.id))?.redeployError).toMatch(
      /4 personas are bound/,
    );
  });

  it("redeploys a Cloudflare copy the same way, through the deploy queue", async ({
    expect,
  }) => {
    const copy = await deployedCopy("off", "cloudflare");
    await ctx.alepha.inject(AppController).protectApp.fetch(
      {
        params: { projectId: ctx.projectId, app: "shop", env: "staging" },
        body: {},
      },
      ctx.as(ctx.owner),
    );
    await later(61);
    const redeploys = (
      await rows().deployments.findMany({
        where: { instanceId: { eq: copy.id } },
      })
    ).filter((it) => it.status !== "succeeded");
    expect(redeploys.map((it) => it.log[0]?.text)).toEqual([
      "protection changed",
    ]);
    // Its secret set carries the new credential when the run opens it.
    expect(
      (await ctx.alepha.inject(AppSecretService).open(copy.id))
        .SITE_GATE_PASSWORD,
    ).toBeTruthy();
  });
});
