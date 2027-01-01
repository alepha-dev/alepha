import { ProjectCapabilityController, ProjectController } from "@lore/core/api";
import { Alepha, z } from "alepha";
import { AdminUserController, AlephaApiUsers } from "alepha/api/users";
import {
  BAY_OWNED_SECRET_KEYS,
  EXCLUDED_SECRET_KEYS,
} from "alepha/cli/infra-lib";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { AlephaFake, FakeProvider } from "alepha/testing/faker";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  AppController,
  AppSecretController,
  AppSecretService,
  DeployService,
  LoreShipApi,
} from "../src/api/index.ts";
import {
  appInstances,
  artifacts,
  LORE_MANAGED_SECRET_KEYS,
} from "../src/schemas/index.ts";
import { DeployTargetRows } from "./support/deployTargets.ts";

/**
 * A copy's persona access mode and the Lore-managed row it travels as
 * (#Q4596): `TEST_ACCOUNTS_KEY`, minted once per turn-on. It is a row of the
 * copy's secret set, so the deploy and a Bay machine's pull carry it; a person
 * can neither set nor delete it by name.
 */
const adminUser = { id: crypto.randomUUID(), roles: ["admin"] };

const userDataSchema = z.object({ username: z.string(), email: z.email() });

class TestRows {
  public readonly instances = $repository(appInstances);
  public readonly artifacts = $repository(artifacts);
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

describe("a copy's persona mode", () => {
  let alepha: Alepha;

  beforeEach(async () => {
    alepha = await setup();
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const world = async (env = "east-preview") => {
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
        .createProject.fetch(
          { body: { title: `Personas ${crypto.randomUUID().slice(0, 8)}` } },
          { user },
        )
    ).data;
    await alepha.inject(ProjectCapabilityController).setCapability.fetch(
      {
        params: { projectId: project.id, key: "ship" },
        body: { enabled: true, options: { deploy: true } },
      },
      { user },
    );
    const instance = (
      await alepha
        .inject(AppController)
        .createApp.fetch(
          { params: { projectId: project.id }, body: { app: "my-app", env } },
          { user },
        )
    ).data;
    return { user, project, instance };
  };

  const setMode = async (
    w: Awaited<ReturnType<typeof world>>,
    body: {
      personaMode: "off" | "agents";
      confirmProduction?: boolean;
    },
  ) =>
    (
      await alepha.inject(AppController).updateApp.fetch(
        {
          params: {
            projectId: w.project.id,
            app: w.instance.app,
            env: w.instance.env,
          },
          body,
        },
        { user: w.user },
      )
    ).data;

  const opened = (w: { instance: { id: string } }) =>
    alepha.inject(AppSecretService).open(w.instance.id);

  it("is off by default, with no key in the set", async () => {
    const w = await world();
    expect(w.instance.personaMode).toBe("off");
    expect(await opened(w)).not.toHaveProperty("TEST_ACCOUNTS_KEY");
  });

  it("writes the key as a row the deploy opens", async () => {
    const w = await world();
    const updated = await setMode(w, { personaMode: "agents" });

    expect(updated.personaMode).toBe("agents");
    const set = await opened(w);
    expect(set.TEST_ACCOUNTS_KEY).toMatch(/^[A-Za-z0-9_-]{64}$/);
  });

  it("keeps the key stable across opens", async () => {
    const w = await world();
    await setMode(w, { personaMode: "agents" });
    const first = (await opened(w)).TEST_ACCOUNTS_KEY;
    // Two deploys open the set twice: the same key both times.
    expect((await opened(w)).TEST_ACCOUNTS_KEY).toBe(first);
  });

  it("has no public mode (#Q5259)", async () => {
    const w = await world();
    await expect(
      setMode(w, { personaMode: "public" as "agents" }),
    ).rejects.toThrow();
  });

  it("deletes the key when set off, and mints a new key when turned on again", async () => {
    const w = await world();
    await setMode(w, { personaMode: "agents" });
    const first = (await opened(w)).TEST_ACCOUNTS_KEY;

    await setMode(w, { personaMode: "off" });
    const off = await opened(w);
    expect(off).not.toHaveProperty("TEST_ACCOUNTS_KEY");

    await setMode(w, { personaMode: "agents" });
    expect((await opened(w)).TEST_ACCOUNTS_KEY).not.toBe(first);
  });

  it("refuses any mode but off on production without a confirmation", async () => {
    const w = await world("production");

    await expect(setMode(w, { personaMode: "agents" })).rejects.toThrow(
      /production copy/,
    );
    expect(await opened(w)).not.toHaveProperty("TEST_ACCOUNTS_KEY");

    const updated = await setMode(w, {
      personaMode: "agents",
      confirmProduction: true,
    });
    expect(updated.personaMode).toBe("agents");
    expect(updated.personaModeConfirmed).toBe(true);

    const off = await setMode(w, { personaMode: "off" });
    expect(off.personaModeConfirmed).toBeUndefined();
  });

  it("reaches a machine's pull, which leaves out only Bay's own names", async () => {
    const w = await world();
    const rows = alepha.inject(TestRows);
    const machine = await alepha.inject(DeployTargetRows).machine(w.project.id);
    await rows.instances.updateById(w.instance.id, { machineId: machine.id });

    await setMode(w, { personaMode: "agents" });
    const pulled = await alepha
      .inject(AppSecretService)
      .open(w.instance.id, { except: BAY_OWNED_SECRET_KEYS });
    expect(pulled.TEST_ACCOUNTS_KEY).toBeTruthy();
  });

  it("records on the deployment the mode it was queued with", async () => {
    const w = await world();
    const rows = alepha.inject(TestRows);
    const machine = await alepha.inject(DeployTargetRows).machine(w.project.id);
    await rows.instances.updateById(w.instance.id, { machineId: machine.id });
    await rows.artifacts.create({
      projectId: w.project.id,
      app: "my-app",
      tag: "0.30.0",
      runtime: "node",
      format: "archive",
      sha256: "a".repeat(64),
      size: 10,
      fileId: crypto.randomUUID(),
    } as never);

    await setMode(w, { personaMode: "agents" });
    const row = await alepha.inject(DeployService).queue({
      projectId: w.project.id,
      instanceId: w.instance.id,
      tag: "0.30.0",
    });
    expect(row.personaMode).toBe("agents");
  });

  describe("the Lore-managed names", () => {
    it("leaves the deploy chain's never-pushed list untouched", () => {
      for (const key of LORE_MANAGED_SECRET_KEYS.keys()) {
        expect(EXCLUDED_SECRET_KEYS.has(key)).toBe(false);
      }
    });

    it.each([...LORE_MANAGED_SECRET_KEYS.keys()])(
      "refuses %s on the Environment tab, naming the control that owns it",
      async (key) => {
        const w = await world();
        await expect(
          alepha.inject(AppSecretController).setAppSecret.fetch(
            {
              params: { projectId: w.project.id, instanceId: w.instance.id },
              body: { key: key.toLowerCase(), value: "a-value-long-enough" },
            },
            { user: w.user },
          ),
        ).rejects.toThrow(/managed by Lore/);
        await expect(
          alepha.inject(AppSecretController).importAppSecrets.fetch(
            {
              params: { projectId: w.project.id, instanceId: w.instance.id },
              body: { entries: [{ key, value: "a-value-long-enough" }] },
            },
            { user: w.user },
          ),
        ).rejects.toThrow(/managed by Lore/);
      },
    );

    it("lists them as reserved, marks them managed, and refuses their deletion", async () => {
      const w = await world();
      await setMode(w, { personaMode: "agents" });

      const listed = (
        await alepha.inject(AppSecretController).listAppSecrets.fetch(
          {
            params: { projectId: w.project.id, instanceId: w.instance.id },
          },
          { user: w.user },
        )
      ).data;
      expect(listed.reserved).toContain("TEST_ACCOUNTS_KEY");
      expect(listed.reserved).toContain("SITE_GATE_PASSWORD");
      const key = listed.items.find((it) => it.key === "TEST_ACCOUNTS_KEY");
      expect(key?.managed).toBe(true);
      expect(key?.kind).toBe("secret");

      await expect(
        alepha.inject(AppSecretController).deleteAppSecret.fetch(
          {
            params: {
              projectId: w.project.id,
              instanceId: w.instance.id,
              key: "TEST_ACCOUNTS_KEY",
            },
          },
          { user: w.user },
        ),
      ).rejects.toThrow(/managed by Lore/);
    });

    it("refuses a name it does not manage on the protected path", async () => {
      const w = await world();
      await expect(
        alepha.inject(AppSecretService).setManaged({
          instanceId: w.instance.id,
          key: "DATABASE_URL",
          value: "x",
        }),
      ).rejects.toThrow(/not a name Lore manages/);
    });
  });
});
