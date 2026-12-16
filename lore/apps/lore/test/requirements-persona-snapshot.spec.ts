import { ProjectCapabilityController } from "@lore/core/api";
import { machineProjects, machines, projects } from "@lore/core/schemas";
import { PersonaController } from "@lore/plan-requirements/api";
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
  public readonly machines = $repository(machines);
  public readonly loans = $repository(machineProjects);
  public readonly projects = $repository(projects);
}

/**
 * No deployed copy carries its personas (#Q5259): there is no public demo
 * mode, so a deploy writes no `LORE_PERSONAS` and Lore serves no persona
 * picture without a session.
 */
describe("a deployed copy's personas", () => {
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
   * `shop/staging` on a Bay machine lent to the project, with a build to ship.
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
    const machine = await rows.machines.create({
      projectId: ctx.projectId,
      slug: `bay-${crypto.randomUUID().slice(0, 6)}`,
      config: { apps: { enabled: true } },
    });
    await rows.loans.create({
      machineId: machine.id,
      projectId: ctx.projectId,
    });
    await rows.copies.updateById(copy.id, { machineId: machine.id });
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

  const setMode = (mode: "off" | "agents") =>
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

  it("are never written into its environment, in agents mode or with a picture", async ({
    expect,
  }) => {
    const copy = await aCopy();
    await persona({ name: "Léa Martin", alephaRole: "manager" });
    await setMode("agents");

    await deploy(copy.id);

    const secrets = ctx.alepha.inject(AppSecretService);
    const cloudflare = await secrets.open(copy.id);
    const bay = await secrets.open(copy.id, { except: BAY_OWNED_SECRET_KEYS });
    expect(cloudflare.LORE_PERSONA_MODE).toBe("agents");
    expect(cloudflare).not.toHaveProperty("LORE_PERSONAS");
    expect(bay).not.toHaveProperty("LORE_PERSONAS");
  });

  it("refuses public as a mode", async ({ expect }) => {
    await aCopy();
    await expect(setMode("public" as "agents")).rejects.toThrow();
  });

  it("serves no persona picture without a session", async ({ expect }) => {
    await aCopy();
    const lea = await persona({ name: "Léa" });
    const saved = (
      await ctx.alepha.inject(PersonaController).uploadPersonaAvatar.fetch(
        {
          params: { id: lea.id },
          body: {
            file: new File([new Uint8Array([137, 80, 78, 71, 9, 9])], "a.png", {
              type: "image/png",
            }),
          },
        },
        ctx.as(ctx.owner),
      )
    ).data;
    await setMode("agents");
    expect(saved.avatarHash).toBeTruthy();
    const res = await fetch(
      `${ctx.baseUrl}/public/persona-avatars/${saved.avatarHash}`,
    );
    expect(res.status).toBe(404);
  });
});
