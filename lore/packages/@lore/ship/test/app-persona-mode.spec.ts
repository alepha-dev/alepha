import { ProjectCapabilityController, ProjectController } from "@lore/core/api";
import { hostProjects, hosts } from "@lore/core/schemas";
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

/**
 * A copy's persona access mode and the two Lore-managed rows it travels as
 * (#Q4596): `LORE_PERSONA_KEY`, minted once per turn-on, and
 * `LORE_PERSONA_MODE`. Both are rows of the copy's secret set, so the deploy
 * and a Bay machine's pull carry them; a person can neither set nor delete
 * one by name.
 */
const adminUser = { id: crypto.randomUUID(), roles: ["admin"] };

const userDataSchema = z.object({ username: z.string(), email: z.email() });

class TestRows {
  public readonly hosts = $repository(hosts);
  public readonly grants = $repository(hostProjects);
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
      personaMode: "off" | "agents" | "public";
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
    expect(await opened(w)).not.toHaveProperty("LORE_PERSONA_KEY");
  });

  it("writes the key and the mode as rows the deploy opens", async () => {
    const w = await world();
    const updated = await setMode(w, { personaMode: "agents" });

    expect(updated.personaMode).toBe("agents");
    const set = await opened(w);
    expect(set.LORE_PERSONA_MODE).toBe("agents");
    expect(set.LORE_PERSONA_KEY).toMatch(/^[A-Za-z0-9_-]{64}$/);
  });

  it("keeps the key stable across opens and between agents and public", async () => {
    const w = await world();
    await setMode(w, { personaMode: "agents" });
    const first = (await opened(w)).LORE_PERSONA_KEY;
    // Two deploys open the set twice: the same key both times.
    expect((await opened(w)).LORE_PERSONA_KEY).toBe(first);

    await setMode(w, { personaMode: "public" });
    const set = await opened(w);
    expect(set.LORE_PERSONA_KEY).toBe(first);
    expect(set.LORE_PERSONA_MODE).toBe("public");
  });

  it("deletes both rows when set off, and mints a new key when turned on again", async () => {
    const w = await world();
    await setMode(w, { personaMode: "agents" });
    const first = (await opened(w)).LORE_PERSONA_KEY;

    await setMode(w, { personaMode: "off" });
    const off = await opened(w);
    expect(off).not.toHaveProperty("LORE_PERSONA_KEY");
    expect(off).not.toHaveProperty("LORE_PERSONA_MODE");

    await setMode(w, { personaMode: "agents" });
    expect((await opened(w)).LORE_PERSONA_KEY).not.toBe(first);
  });

  it("refuses any mode but off on production without a confirmation", async () => {
    const w = await world("production");

    for (const personaMode of ["agents", "public"] as const) {
      await expect(setMode(w, { personaMode })).rejects.toThrow(
        /production copy/,
      );
    }
    expect(await opened(w)).not.toHaveProperty("LORE_PERSONA_KEY");

    const updated = await setMode(w, {
      personaMode: "agents",
      confirmProduction: true,
    });
    expect(updated.personaMode).toBe("agents");
    expect(updated.personaModeConfirmed).toBe(true);

    const off = await setMode(w, { personaMode: "off" });
    expect(off.personaModeConfirmed).toBeUndefined();
  });

  it("reaches a Bay machine's pull, which leaves out only Bay's own names", async () => {
    const w = await world();
    const rows = alepha.inject(TestRows);
    const host = await rows.hosts.create({
      ownerUserId: w.user.id,
      projectId: w.project.id,
      slug: `bay-${crypto.randomUUID().slice(0, 6)}`,
      type: "bay",
      deployAllowed: true,
    });
    await rows.grants.create({ hostId: host.id, projectId: w.project.id });
    await rows.instances.updateById(w.instance.id, { hostId: host.id });

    await setMode(w, { personaMode: "public" });
    const pulled = await alepha
      .inject(AppSecretService)
      .open(w.instance.id, { except: BAY_OWNED_SECRET_KEYS });
    expect(pulled.LORE_PERSONA_MODE).toBe("public");
    expect(pulled.LORE_PERSONA_KEY).toBeTruthy();
  });

  it("records on the deployment the mode it was queued with", async () => {
    const w = await world();
    const rows = alepha.inject(TestRows);
    const host = await rows.hosts.create({
      ownerUserId: w.user.id,
      projectId: w.project.id,
      slug: `bay-${crypto.randomUUID().slice(0, 6)}`,
      type: "bay",
      deployAllowed: true,
      credentialStatus: "valid",
    } as never);
    await rows.grants.create({ hostId: host.id, projectId: w.project.id });
    await rows.instances.updateById(w.instance.id, { hostId: host.id });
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
      expect(listed.reserved).toContain("LORE_PERSONA_KEY");
      expect(listed.reserved).toContain("SITE_GATE_PASSWORD");
      const key = listed.items.find((it) => it.key === "LORE_PERSONA_KEY");
      expect(key?.managed).toBe(true);
      expect(key?.kind).toBe("secret");

      await expect(
        alepha.inject(AppSecretController).deleteAppSecret.fetch(
          {
            params: {
              projectId: w.project.id,
              instanceId: w.instance.id,
              key: "LORE_PERSONA_KEY",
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
