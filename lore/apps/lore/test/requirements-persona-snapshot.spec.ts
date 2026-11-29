import { ProjectCapabilityController } from "@lore/core/api";
import { hostProjects, hosts, projects } from "@lore/core/schemas";
import {
  PersonaController,
  PersonaSnapshotService,
} from "@lore/plan-requirements/api";
import { AppController, AppSecretService, DeployService } from "@lore/ship/api";
import { appInstances, artifacts } from "@lore/ship/schemas";
import { BAY_OWNED_SECRET_KEYS } from "alepha/cli/infra-lib";
import { $repository } from "alepha/orm";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type RequirementsProject,
  requirementsProject,
} from "./fixtures/requirementsProject.ts";

class Rows {
  public readonly copies = $repository(appInstances);
  public readonly artifacts = $repository(artifacts);
  public readonly hosts = $repository(hosts);
  public readonly grants = $repository(hostProjects);
  public readonly projects = $repository(projects);
}

/**
 * `LORE_PERSONAS` (#Q4605): built at each deploy of a public demo copy from
 * the personas bound to it, carried by both hosts as a Lore-managed row,
 * removed in any other mode, refused over its cap rather than truncated.
 * And the public avatar route its cards load.
 */
describe("the personas snapshot of a public demo copy", () => {
  let ctx: RequirementsProject;

  beforeEach(async () => {
    ctx = await requirementsProject({
      probes: [Rows],
      env: {
        APP_SECRET: "a-strong-and-unique-app-secret-for-tests",
        PUBLIC_URL: "https://lore.example.app",
      },
    });
    await ctx.alepha.inject(ProjectCapabilityController).setCapability.fetch(
      {
        params: { projectId: ctx.projectId, key: "ship" },
        body: { enabled: true, options: { track: true, deploy: true } },
      },
      ctx.as(ctx.owner),
    );
  });

  afterEach(async () => {
    await ctx.alepha.stop();
  });

  /**
   * `shop/staging` on a Bay host lent to the project, with a build to ship.
   */
  const aCopy = async () => {
    const rows = ctx.alepha.inject(Rows);
    const copy = (
      await ctx.alepha.inject(AppController).createApp.fetch(
        {
          params: { projectId: ctx.projectId },
          body: { app: "shop", env: "staging" },
        },
        ctx.as(ctx.owner),
      )
    ).data;
    const host = await rows.hosts.create({
      ownerUserId: ctx.owner,
      projectId: ctx.projectId,
      slug: `bay-${crypto.randomUUID().slice(0, 6)}`,
      type: "bay",
      deployAllowed: true,
      credentialStatus: "valid",
    } as never);
    await rows.grants.create({ hostId: host.id, projectId: ctx.projectId });
    await rows.copies.updateById(copy.id, { hostId: host.id });
    await rows.artifacts.create({
      projectId: ctx.projectId,
      app: "shop",
      tag: "1.0.0",
      runtime: "node",
      format: "archive",
      sha256: "a".repeat(64),
      size: 10,
      fileId: crypto.randomUUID(),
    } as never);
    return copy;
  };

  const setMode = (mode: "off" | "agents" | "public") =>
    ctx.alepha.inject(AppController).updateApp.fetch(
      {
        params: { projectId: ctx.projectId, app: "shop", env: "staging" },
        body: { personaMode: mode },
      },
      ctx.as(ctx.owner),
    );

  const deploy = (instanceId: string) =>
    ctx.alepha.inject(DeployService).queue({
      projectId: ctx.projectId,
      instanceId,
      tag: "1.0.0",
    });

  const persona = async (body: Record<string, unknown>) =>
    (
      await ctx.alepha.inject(PersonaController).createPersona.fetch(
        {
          params: { projectId: ctx.projectId },
          body: {
            environmentApp: "shop",
            environmentEnv: "staging",
            ...body,
          } as never,
        },
        ctx.as(ctx.owner),
      )
    ).data;

  it("carries card and sign-in fields only, on both hosts' paths", async ({
    expect,
  }) => {
    const copy = await aCopy();
    const lea = await persona({
      name: "Léa Martin",
      role: "Shop manager",
      who: "A long story nobody's card needs.",
      goals: "Ship fast",
      alephaRole: "manager",
      attributes: { team: "north" },
    });
    await persona({ name: "Elsewhere", environmentEnv: "production" });
    await setMode("public");

    await deploy(copy.id);

    const secrets = ctx.alepha.inject(AppSecretService);
    const cloudflare = await secrets.open(copy.id);
    const bay = await secrets.open(copy.id, { except: BAY_OWNED_SECRET_KEYS });
    expect(bay.LORE_PERSONAS).toBe(cloudflare.LORE_PERSONAS);
    const slug = (await ctx.alepha
      .inject(Rows)
      .projects.findById(ctx.projectId))!.slug;
    expect(JSON.parse(cloudflare.LORE_PERSONAS!)).toEqual({
      v: 1,
      personas: [
        {
          id: String(lea.id),
          number: lea.number,
          name: "Léa Martin",
          title: "Shop manager",
          email: `persona-${lea.number}.${slug}@personas.invalid`,
          role: "manager",
          attributes: { team: "north" },
        },
      ],
    });
  });

  it("is removed at the next deploy once the copy leaves public mode", async ({
    expect,
  }) => {
    const copy = await aCopy();
    await persona({ name: "Léa" });
    await setMode("public");
    await deploy(copy.id);
    expect(
      await ctx.alepha.inject(AppSecretService).has(copy.id, "LORE_PERSONAS"),
    ).toBe(true);

    await setMode("agents");
    await deploy(copy.id);
    expect(
      await ctx.alepha.inject(AppSecretService).has(copy.id, "LORE_PERSONAS"),
    ).toBe(false);
  });

  it("refuses the deploy over the cap, with the count, and never truncates", async ({
    expect,
  }) => {
    const copy = await aCopy();
    const attributes = Object.fromEntries(
      Array.from({ length: 10 }, (_, i) => [`key${i}`, "v".repeat(200)]),
    );
    for (let i = 0; i < 4; i++) {
      await persona({ name: `Persona ${i}`, attributes });
    }
    await setMode("public");

    await expect(deploy(copy.id)).rejects.toThrow(
      /4 personas are bound to shop\/staging .* which is 2 of them/,
    );
    expect(
      await ctx.alepha.inject(AppSecretService).has(copy.id, "LORE_PERSONAS"),
    ).toBe(false);
  });

  describe("the public avatar route", () => {
    const png = () =>
      new File([new Uint8Array([137, 80, 78, 71, 9, 9])], "a.png", {
        type: "image/png",
      });

    it("serves a public demo persona's picture by its hash, cached for good, and 404 otherwise", async ({
      expect,
    }) => {
      const copy = await aCopy();
      const lea = await persona({ name: "Léa" });
      const saved = (
        await ctx.alepha
          .inject(PersonaController)
          .uploadPersonaAvatar.fetch(
            { params: { id: lea.id }, body: { file: png() } },
            ctx.as(ctx.owner),
          )
      ).data;
      const url = `${ctx.baseUrl}${PersonaSnapshotService.AVATAR_PATH}/${saved.avatarHash}`;

      // Agents mode: not public.
      await setMode("agents");
      expect((await fetch(url)).status).toBe(404);

      await setMode("public");
      const res = await fetch(url);
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toContain("immutable");

      await deploy(copy.id);
      const snapshot = JSON.parse(
        (await ctx.alepha.inject(AppSecretService).open(copy.id))
          .LORE_PERSONAS!,
      );
      expect(snapshot.personas[0].avatar).toBe(
        `https://lore.example.app${PersonaSnapshotService.AVATAR_PATH}/${saved.avatarHash}`,
      );

      expect(
        (
          await fetch(
            `${ctx.baseUrl}${PersonaSnapshotService.AVATAR_PATH}/0000000000000000`,
          )
        ).status,
      ).toBe(404);
    });
  });
});
