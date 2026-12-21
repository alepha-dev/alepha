import { ProjectCapabilityController, ProjectController } from "@lore/core/api";
import { Alepha, z } from "alepha";
import { AdminUserController, AlephaApiUsers } from "alepha/api/users";
import { BAY_OWNED_SECRET_KEYS } from "alepha/cli/infra-lib";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { $route, AlephaServer, ServerProvider } from "alepha/server";
import { AlephaFake, FakeProvider } from "alepha/testing/faker";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  AppController,
  AppSecretController,
  AppSecretService,
  LoreShipApi,
} from "../src/api/index.ts";
import { appInstances, artifacts, deployments } from "../src/schemas/index.ts";
import { DeployTargetRows } from "./support/deployTargets.ts";

/**
 * Protect the app (#Q4615): a copy's username and password, two Lore-managed
 * rows of its secret set that turn the framework's site gate on at the next
 * deploy, on Cloudflare and on a Bay alike.
 */
const adminUser = { id: crypto.randomUUID(), roles: ["admin"] };
const userDataSchema = z.object({ username: z.string(), email: z.email() });

class TestRows {
  public readonly instances = $repository(appInstances);
  public readonly artifacts = $repository(artifacts);
  public readonly deployments = $repository(deployments);
}

const setup = async () => {
  const alepha = Alepha.create({
    env: {
      LOG_LEVEL: "error",
      SERVER_PORT: 0,
      DATABASE_URL: ":memory:",
      APP_SECRET: "a-strong-and-unique-app-secret-for-tests",
    },
  });
  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with(AlephaFake);
  alepha.with(LoreShipApi);
  alepha.with(TestRows);
  alepha.with(DeployTargetRows);
  await alepha.start();
  return alepha;
};

describe("Protect the app", () => {
  let alepha: Alepha;

  beforeEach(async () => {
    alepha = await setup();
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const world = async () => {
    const fake = alepha.inject(FakeProvider).generate(userDataSchema);
    const created = await alepha
      .inject(AdminUserController)
      .createUser.fetch(
        { body: { ...fake, roles: ["user"] } },
        { user: adminUser },
      );
    const user = { id: created.data.id, roles: created.data.roles };
    const project = (
      await alepha
        .inject(ProjectController)
        .createProject.fetch({ body: { title: "Acme Shop" } }, { user })
    ).data;
    await alepha.inject(ProjectCapabilityController).setCapability.fetch(
      {
        params: { projectId: project.id, key: "ship" },
        body: { enabled: true, options: { deploy: true } },
      },
      { user },
    );
    const instance = (
      await alepha.inject(AppController).createApp.fetch(
        {
          params: { projectId: project.id },
          body: { app: "shop", env: "staging" },
        },
        { user },
      )
    ).data;
    const pair = { projectId: project.id, app: "shop", env: "staging" };
    return { user, project, instance, pair };
  };

  const api = () => alepha.inject(AppController);

  it("generates a password, defaults the username to the project slug, and writes both rows", async () => {
    const w = await world();
    const made = (
      await api().protectApp.fetch(
        { params: w.pair, body: {} },
        { user: w.user },
      )
    ).data;
    expect(made.generated).toBe(true);
    expect(made.username).toBe(w.project.slug);
    expect(made.password).toHaveLength(24);

    const cloudflare = await alepha
      .inject(AppSecretService)
      .open(w.instance.id);
    expect(cloudflare.SITE_GATE_USERNAME).toBe(w.project.slug);
    expect(cloudflare.SITE_GATE_PASSWORD).toBe(made.password);
    const bay = await alepha
      .inject(AppSecretService)
      .open(w.instance.id, { except: BAY_OWNED_SECRET_KEYS });
    expect(bay.SITE_GATE_PASSWORD).toBe(made.password);

    const read = (
      await api().getApp.fetch({ params: w.pair }, { user: w.user })
    ).data;
    expect(read.siteGate).toEqual({ username: w.project.slug });
  });

  it("takes a typed password of 10 characters or more, and refuses a shorter one (#Q5859)", async () => {
    const w = await world();
    await expect(
      api().protectApp.fetch(
        { params: w.pair, body: { password: "nine-char" } },
        { user: w.user },
      ),
    ).rejects.toThrow(/at least 10/);
    for (const password of ["ten-chars!", "eleven-char"]) {
      const typed = (
        await api().protectApp.fetch(
          { params: w.pair, body: { password } },
          { user: w.user },
        )
      ).data;
      expect(typed).toMatchObject({ password, generated: false });
    }
    const made = (
      await api().protectApp.fetch(
        {
          params: w.pair,
          body: { username: "demo", password: "a-long-password!" },
        },
        { user: w.user },
      )
    ).data;
    expect(made).toEqual({
      username: "demo",
      password: "a-long-password!",
      generated: false,
    });
  });

  it("reveals the credential under app:manage, and off deletes both rows", async () => {
    const w = await world();
    const made = (
      await api().protectApp.fetch(
        { params: w.pair, body: {} },
        { user: w.user },
      )
    ).data;
    const shown = (
      await api().getAppProtection.fetch({ params: w.pair }, { user: w.user })
    ).data;
    expect(shown).toEqual({
      protected: true,
      username: made.username,
      password: made.password,
    });

    await api().unprotectApp.fetch({ params: w.pair }, { user: w.user });
    const set = await alepha.inject(AppSecretService).open(w.instance.id);
    expect(set).not.toHaveProperty("SITE_GATE_USERNAME");
    expect(set).not.toHaveProperty("SITE_GATE_PASSWORD");
    expect(
      (await api().getAppProtection.fetch({ params: w.pair }, { user: w.user }))
        .data,
    ).toEqual({ protected: false });
  });

  it("adopts rows set by hand before it existed, as protected", async () => {
    const w = await world();
    // What a person set on the Environment tab before the names were managed:
    // sealed, with no readable copy.
    await alepha.inject(AppSecretService).setManaged({
      instanceId: w.instance.id,
      key: "SITE_GATE_USERNAME",
      value: "legacy",
    });
    await alepha.inject(AppSecretService).setManaged({
      instanceId: w.instance.id,
      key: "SITE_GATE_PASSWORD",
      value: "a-legacy-password",
    });
    const read = (
      await api().getApp.fetch({ params: w.pair }, { user: w.user })
    ).data;
    expect(read.siteGate).toEqual({});
    expect(
      (await api().getAppProtection.fetch({ params: w.pair }, { user: w.user }))
        .data,
    ).toEqual({
      protected: true,
      username: "legacy",
      password: "a-legacy-password",
    });
  });

  it("refuses the names on the Environment tab", async () => {
    const w = await world();
    await expect(
      alepha.inject(AppSecretController).setAppSecret.fetch(
        {
          params: { projectId: w.project.id, instanceId: w.instance.id },
          body: { key: "SITE_GATE_PASSWORD", value: "something-long" },
        },
        { user: w.user },
      ),
    ).rejects.toThrow(/Protect the app/);
  });

  it("puts the copy behind the gate once deployed: 401 without the credential, 200 on /health", async () => {
    const w = await world();
    await api().protectApp.fetch(
      { params: w.pair, body: {} },
      { user: w.user },
    );
    // The set as the deploy hands it to the app.
    const env = await alepha.inject(AppSecretService).open(w.instance.id);

    class Copy {
      home = $route({ path: "/", handler: () => "home" });
    }
    const app = Alepha.create({
      env: {
        LOG_LEVEL: "error",
        SERVER_PORT: 0,
        APP_SECRET: "the-copy-secret-for-tests",
        ...env,
      },
    })
      .with(AlephaServer)
      .with(Copy);
    await app.start();
    const host = app.inject(ServerProvider).hostname;
    expect((await fetch(`${host}/`)).status).toBe(401);
    expect((await fetch(`${host}/health`)).status).toBe(200);
    const ok = await fetch(`${host}/`, {
      headers: {
        "x-site-gate": `${env.SITE_GATE_USERNAME}:${env.SITE_GATE_PASSWORD}`,
      },
    });
    expect(ok.status).toBe(200);
    await app.stop();
  });

  describe("Redeploy now", () => {
    const onBay = async (w: Awaited<ReturnType<typeof world>>) => {
      const rows = alepha.inject(TestRows);
      const machine = await alepha
        .inject(DeployTargetRows)
        .machine(w.project.id);
      await rows.instances.updateById(w.instance.id, {
        machineId: machine.id,
      });
      const artifact = await rows.artifacts.create({
        projectId: w.project.id,
        app: "shop",
        tag: "1.0.0",
        runtime: "node",
        format: "archive",
        sha256: "a".repeat(64),
        size: 10,
        fileId: crypto.randomUUID(),
      } as never);
      return { rows, artifact };
    };

    it("refuses a copy that never deployed", async () => {
      const w = await world();
      await onBay(w);
      await expect(
        api().redeployApp.fetch({ params: w.pair, body: {} }, { user: w.user }),
      ).rejects.toThrow(/never deployed/);
    });

    it("queues an ordinary deploy of the build the copy runs, saying why", async () => {
      const w = await world();
      const { rows, artifact } = await onBay(w);
      await rows.deployments.create({
        projectId: w.project.id,
        instanceId: w.instance.id,
        artifactId: artifact.id,
        app: "shop",
        tag: "1.0.0",
        sha256: "a".repeat(64),
        status: "succeeded",
      });
      const { deploymentId } = (
        await api().redeployApp.fetch(
          { params: w.pair, body: { reason: "protection changed" } },
          { user: w.user },
        )
      ).data;
      const row = await rows.deployments.findById(deploymentId);
      expect(row?.status).toBe("queued");
      expect(row?.artifactId).toBe(artifact.id);
      expect(row?.log[0]?.text).toBe("protection changed");
    });

    it("clears a blocked owed redeploy once it queues one, as Settings' Try again (#Q4796)", async () => {
      const w = await world();
      const { rows, artifact } = await onBay(w);
      await rows.deployments.create({
        projectId: w.project.id,
        instanceId: w.instance.id,
        artifactId: artifact.id,
        app: "shop",
        tag: "1.0.0",
        sha256: "a".repeat(64),
        status: "succeeded",
      });
      await rows.instances.updateById(w.instance.id, {
        redeployReason: "personas updated",
        redeployError: "The persona snapshot is over its cap.",
      } as never);
      const shown = (
        await api().getApp.fetch({ params: w.pair }, { user: w.user })
      ).data;
      expect(shown.redeployError).toBe("The persona snapshot is over its cap.");
      expect(shown.redeployReason).toBe("personas updated");
      await api().redeployApp.fetch(
        { params: w.pair, body: { reason: "personas updated" } },
        { user: w.user },
      );
      const after = await rows.instances.findById(w.instance.id);
      expect(after?.redeployError ?? null).toBeNull();
      expect(after?.redeployReason ?? null).toBeNull();
      expect(after?.redeployDueAt ?? null).toBeNull();
    });
  });
});
