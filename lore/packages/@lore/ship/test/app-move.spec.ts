import {
  accountProjects,
  accounts,
  comments,
  machineProjects,
  machines,
} from "@lore/core/schemas";
import { Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import { AppController, AppService, LoreShipApi } from "../src/api/index.ts";
import {
  appInstances,
  artifacts,
  deployments,
  monitors,
  projectErrorEvents,
  projectErrors,
  sigils,
  stackEnvironments,
  stacks,
} from "../src/schemas/index.ts";
import {
  createTestMemberByProjectId,
  createTestProject,
  DeployTestEntities,
} from "../src/testing/index.ts";

class Rows {
  instances = $repository(appInstances);
  sigils = $repository(sigils);
  artifacts = $repository(artifacts);
  deployments = $repository(deployments);
  monitors = $repository(monitors);
  errors = $repository(projectErrors);
  events = $repository(projectErrorEvents);
  comments = $repository(comments);
  machines = $repository(machines);
  loans = $repository(machineProjects);
  accounts = $repository(accounts);
  accountLinks = $repository(accountProjects);
  stacks = $repository(stacks);
  stackEnvironments = $repository(stackEnvironments);
}

const AT = "2026-12-01T10:00:00.000Z";
const LATER = "2026-12-02T10:00:00.000Z";

/**
 * An app changes project with every copy and what it reported, and nothing
 * is redeployed (#Q6238).
 */
describe("moving an app to another project", () => {
  let alepha: Alepha;
  let rows: Rows;
  let controller: AppController;

  beforeEach(async () => {
    alepha = Alepha.create({
      env: {
        LOG_LEVEL: "error",
        DATABASE_URL: ":memory:",
        APP_SECRET: "app-move-spec-secret-not-the-default",
      },
    });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    alepha.with(LoreShipApi);
    alepha.inject(DeployTestEntities);
    rows = alepha.inject(Rows);
    controller = alepha.inject(AppController);
    await alepha.start();
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const setup = async () => {
    const source = await createTestProject(alepha);
    const user = { id: source.createdBy, roles: ["user"] };
    const target = await createTestProject(alepha);
    await createTestMemberByProjectId(alepha, target.id, user.id, {
      rank: "owner",
    });
    const copyOf = async (app: string, env: string) => {
      await controller.createApp(
        { params: { projectId: source.id }, body: { app, env, sigil: true } },
        { user },
      );
      return alepha.inject(AppService).load(source.id, app, env);
    };
    const move = (as = user) =>
      controller.moveApp(
        {
          params: { projectId: source.id, app: "acme" },
          body: { projectId: target.id },
        },
        { user: as },
      );
    return { source, target, user, copyOf, move };
  };

  const build = (projectId: number, app: string, tag: string) =>
    rows.artifacts.create({
      projectId,
      app,
      tag,
      runtime: "bun",
      sha256: "a".repeat(64),
    });

  const errorOf = (
    projectId: number,
    fingerprint: string,
    over: Record<string, unknown> = {},
  ) =>
    rows.errors.create({
      projectId,
      fingerprint,
      name: "TypeError",
      message: "x is undefined",
      firstSeenAt: AT,
      lastSeenAt: AT,
      ...over,
    });

  it("takes the copies, sigils, builds, deploys, monitors and errors, unchanged", async ({
    expect,
  }) => {
    const { source, target, copyOf, move } = await setup();
    const production = await copyOf("acme", "production");
    await copyOf("acme", "staging");
    const other = await copyOf("other", "production");
    await rows.instances.updateById(production.id, {
      resourceName: "source-acme",
      url: "https://acme.example.com",
    });
    const before = await rows.instances.getById(production.id);
    const sigil = await rows.sigils.getById(production.sigilId!);
    await build(source.id, "acme", "1.0.0");
    await build(source.id, "acme", "latest");
    await build(source.id, "other", "latest");
    const newer = await build(target.id, "acme", "latest");
    const deployment = await rows.deployments.create({
      projectId: source.id,
      instanceId: production.id,
      app: "acme",
      tag: "1.0.0",
      sha256: "a".repeat(64),
      status: "succeeded",
    });
    const monitor = await rows.monitors.create({
      projectId: source.id,
      appInstanceId: production.id,
      name: "acme",
      kind: "http",
      target: "https://acme.example.com",
      statusSince: AT,
      nextCheckAt: AT,
    });
    const crash = await errorOf(source.id, "crash", {
      sigilId: production.sigilId,
      status: "quest:12",
    });
    const outage = await errorOf(
      source.id,
      `uptime:${source.id}:${monitor.id}`,
    );
    const elsewhere = await errorOf(source.id, "theirs", {
      sigilId: other.sigilId,
    });
    const said = await rows.comments.create({
      projectId: source.id,
      subjectType: "error",
      subjectId: crash.id,
      body: "seen on Safari",
    });

    const result = await move();

    expect(result).toMatchObject({
      app: "acme",
      envs: ["production", "staging"],
      from: { id: source.id },
      to: { id: target.id },
      artifacts: 1,
      artifactsKept: 1,
      errors: 2,
    });
    const after = await rows.instances.getById(production.id);
    expect(after).toEqual({ ...before, projectId: target.id });
    expect(await rows.sigils.getById(sigil.id)).toEqual({
      ...sigil,
      projectId: target.id,
    });
    expect((await rows.deployments.getById(deployment.id)).projectId).toBe(
      target.id,
    );
    expect((await rows.monitors.getById(monitor.id)).projectId).toBe(target.id);
    expect(await rows.errors.getById(crash.id)).toMatchObject({
      projectId: target.id,
      status: "quest:12",
    });
    expect(await rows.errors.getById(outage.id)).toMatchObject({
      projectId: target.id,
      fingerprint: `uptime:${target.id}:${monitor.id}`,
    });
    expect((await rows.comments.getById(said.id)).projectId).toBe(target.id);

    const builds = await rows.artifacts.findMany({
      where: { projectId: { eq: target.id } },
    });
    expect(builds.map((it) => it.tag).toSorted()).toEqual(["1.0.0", "latest"]);
    expect(builds.find((it) => it.tag === "latest")!.id).toBe(newer.id);

    // Nothing of the app next to it.
    expect((await rows.instances.getById(other.id)).projectId).toBe(source.id);
    expect((await rows.errors.getById(elsewhere.id)).projectId).toBe(source.id);
    expect(await rows.artifacts.count({ projectId: { eq: source.id } })).toBe(
      1,
    );
  });

  it("folds an error the target already has into the target's", async ({
    expect,
  }) => {
    const { source, target, copyOf, move } = await setup();
    const copy = await copyOf("acme", "production");
    const mine = await errorOf(source.id, "same", {
      sigilId: copy.sigilId,
      count: 3,
      lastSeenAt: LATER,
    });
    await rows.events.create({ projectErrorId: mine.id, kind: "resolved" });
    const theirs = await errorOf(target.id, "same", {
      count: 4,
      status: "ignored",
    });

    expect((await move()).errors).toBe(1);

    expect(await rows.errors.findById(mine.id)).toBeUndefined();
    expect(await rows.errors.getById(theirs.id)).toMatchObject({
      count: 7,
      status: "ignored",
      firstSeenAt: AT,
      lastSeenAt: LATER,
      sigilId: copy.sigilId,
    });
    expect(await rows.events.count({ projectErrorId: { eq: theirs.id } })).toBe(
      1,
    );
  });

  it("waits for the machine to be lent to the target", async ({ expect }) => {
    const { source, target, copyOf, move } = await setup();
    const copy = await copyOf("acme", "production");
    const machine = await rows.machines.create({
      projectId: source.id,
      slug: "ovh-1",
    });
    await rows.loans.create({ machineId: machine.id, projectId: source.id });
    await rows.instances.updateById(copy.id, { machineId: machine.id });

    await expect(move()).rejects.toThrow(/machine "ovh-1".*lend it/);
    expect((await rows.instances.getById(copy.id)).projectId).toBe(source.id);

    await rows.loans.create({ machineId: machine.id, projectId: target.id });
    await move();
    expect(await rows.instances.getById(copy.id)).toMatchObject({
      projectId: target.id,
      machineId: machine.id,
    });
  });

  it("waits for the account to be lent to the target, for deploys", async ({
    expect,
  }) => {
    const { source, target, copyOf, move } = await setup();
    const copy = await copyOf("acme", "production");
    const account = await rows.accounts.create({
      projectId: source.id,
      name: "cloudflare",
      provider: "cloudflare",
      capabilities: ["deploy", "ingress"],
      config: { accountId: "cf" },
      status: "active",
    } as never);
    await rows.accountLinks.create({
      accountId: account.id,
      projectId: source.id,
    } as never);
    await rows.instances.updateById(copy.id, { accountId: account.id });

    await expect(move()).rejects.toThrow(/account "cloudflare".*lend it/);
    const loan = await rows.accountLinks.create({
      accountId: account.id,
      projectId: target.id,
      capabilities: ["ingress"],
    } as never);
    await expect(move()).rejects.toThrow(/account "cloudflare".*lend it/);
    await rows.accountLinks.updateById(loan.id, { capabilities: ["deploy"] });
    await move();
    expect((await rows.instances.getById(copy.id)).accountId).toBe(account.id);
  });

  it("refuses a copy being deployed, in a stack, or open to personas", async ({
    expect,
  }) => {
    const { source, copyOf, move } = await setup();
    const copy = await copyOf("acme", "production");
    const deployment = await rows.deployments.create({
      projectId: source.id,
      instanceId: copy.id,
      app: "acme",
      tag: "latest",
      sha256: "a".repeat(64),
      status: "queued",
    });
    await expect(move()).rejects.toThrow(/being deployed/);
    await rows.deployments.updateById(deployment.id, { status: "succeeded" });

    await rows.instances.updateById(copy.id, { personaMode: "agents" });
    await expect(move()).rejects.toThrow(/persona sign-in off/);
    await rows.instances.updateById(copy.id, { personaMode: "off" });

    const stack = await rows.stacks.create({
      projectId: source.id,
      name: "shop",
    } as never);
    const environment = await rows.stackEnvironments.create({
      stackId: stack.id,
      env: "production",
    } as never);
    await rows.instances.updateById(copy.id, {
      stackEnvironmentId: environment.id,
    });
    await expect(move()).rejects.toThrow(/part of a stack/);
  });

  it("refuses a name the target uses, and an app nobody has", async ({
    expect,
  }) => {
    const { target, user, copyOf, move } = await setup();
    await expect(move()).rejects.toThrow(/App not found/);
    await copyOf("acme", "production");
    await rows.instances.create({
      projectId: target.id,
      app: "acme",
      env: "staging",
      createdBy: user.id,
    });
    await expect(move()).rejects.toThrow(/already has an app named "acme"/);
  });

  it("needs every right over the app in both projects", async ({ expect }) => {
    const { source, target, copyOf, move } = await setup();
    await copyOf("acme", "production");
    const stranger = await createTestProject(alepha);
    const member = { id: stranger.createdBy, roles: ["user"] };
    await expect(move(member)).rejects.toThrow();

    // An owner of the target, a plain member here: no reading this app's
    // secrets from a project of their own.
    await createTestMemberByProjectId(alepha, target.id, member.id, {
      rank: "owner",
    });
    await createTestMemberByProjectId(alepha, source.id, member.id);
    await expect(move(member)).rejects.toThrow();
    expect(await rows.instances.count({ projectId: { eq: target.id } })).toBe(
      0,
    );
  });
});
