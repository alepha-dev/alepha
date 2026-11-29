import { projects } from "@lore/core/schemas";
import {
  PersonaController,
  RequirementCoverageService,
} from "@lore/plan-requirements/api";
import { appInstances, sigils } from "@lore/ship/schemas";
import { $repository } from "alepha/orm";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type RequirementsProject,
  requirementsProject,
} from "./fixtures/requirementsProject.ts";

class Rows {
  public readonly copies = $repository(appInstances);
  public readonly sigils = $repository(sigils);
  public readonly projects = $repository(projects);
}

/**
 * A persona's Alepha role is picked from what its app copy reported through
 * its sigil (#Q4598, #Q4594); free text while the copy has said nothing. A
 * role it does not run is refused on write and flagged on read, an old
 * free-text value included.
 */
describe("persona roles, realm, attributes and sign-in e-mail", () => {
  let ctx: RequirementsProject;
  let api: PersonaController;

  beforeEach(async () => {
    ctx = await requirementsProject({ probes: [Rows] });
    api = ctx.alepha.inject(PersonaController);
  });

  afterEach(async () => {
    await ctx.alepha.stop();
  });

  /**
   * A copy `shop/staging` whose sigil reported these roles (or nothing).
   */
  const copy = async (
    roles?: Array<{ realm: string; roles: Array<{ name: string }> }>,
  ) => {
    const rows = ctx.alepha.inject(Rows);
    const sigil = await rows.sigils.create({
      projectId: ctx.projectId,
      name: `shop/staging-${crypto.randomUUID().slice(0, 6)}`,
      tokenHash: crypto.randomUUID(),
      tokenPrefix: "sgl_x",
      ...(roles
        ? {
            reportedConfig: { trackers: {}, roles },
            reportedConfigAt: new Date().toISOString(),
          }
        : {}),
    } as never);
    await rows.copies.create({
      projectId: ctx.projectId,
      app: "shop",
      env: "staging",
      sigilId: sigil.id,
    });
  };

  const create = async (member: string, body: Record<string, unknown>) =>
    (
      await api.createPersona.fetch(
        {
          params: { projectId: ctx.projectId },
          body: {
            name: "Léa",
            environmentApp: "shop",
            environmentEnv: "staging",
            ...body,
          } as never,
        },
        ctx.as(member),
      )
    ).data;

  it("offers the copy's reported roles, and says when it reported none", async ({
    expect,
  }) => {
    const member = await ctx.seat("member");
    const choices = () =>
      api.getPersonaRoleChoices.fetch(
        {
          params: { projectId: ctx.projectId },
          query: { app: "shop", env: "staging" },
        },
        ctx.as(member),
      );
    await copy();
    expect((await choices()).data).toEqual({ reported: false, realms: [] });

    await ctx.alepha
      .inject(Rows)
      .copies.deleteMany({ projectId: { eq: ctx.projectId } } as never);
    await copy([{ realm: "users", roles: [{ name: "manager" }] }]);
    expect((await choices()).data).toEqual({
      reported: true,
      realms: [{ realm: "users", roles: [{ name: "manager" }] }],
    });
  });

  it("keeps the role free text while the copy has not reported", async ({
    expect,
  }) => {
    const member = await ctx.seat("member");
    await copy();
    const lea = await create(member, { alephaRole: "manager and auditor" });
    expect(lea.alephaRole).toBe("manager and auditor");
    expect(lea.roleProblem).toBeUndefined();
  });

  it("refuses a role or a realm the copy does not report", async ({
    expect,
  }) => {
    const member = await ctx.seat("member");
    await copy([
      { realm: "users", roles: [{ name: "manager" }, { name: "clerk" }] },
    ]);
    expect(await ctx.statusOf(create(member, { alephaRole: "admin" }))).toBe(
      400,
    );
    expect(
      await ctx.statusOf(
        create(member, { alephaRole: "manager", realm: "citizens" }),
      ),
    ).toBe(400);

    const lea = await create(member, { alephaRole: "manager", realm: "users" });
    expect(lea.roleProblem).toBeUndefined();
    expect(lea.realm).toBe("users");
  });

  it("flags an existing value the copy does not report, on the persona and in coverage", async ({
    expect,
  }) => {
    const member = await ctx.seat("member");
    // Written while the copy had not reported: kept as written.
    await copy();
    const lea = await create(member, { alephaRole: "manager and auditor" });
    // The copy reports its roles afterwards.
    const rows = ctx.alepha.inject(Rows);
    const [row] = await rows.copies.findMany({
      where: { projectId: { eq: ctx.projectId } },
    });
    await rows.sigils.updateById(row!.sigilId!, {
      reportedConfig: {
        trackers: {},
        roles: [{ realm: "users", roles: [{ name: "manager" }] }],
      },
    } as never);

    const read = (
      await api.getPersonaByNumber.fetch(
        { params: { projectId: ctx.projectId, number: lea.number } },
        ctx.as(member),
      )
    ).data;
    expect(read.alephaRole).toBe("manager and auditor");
    expect(read.roleProblem).toBe("role");

    const coverage = await ctx.alepha
      .inject(RequirementCoverageService)
      .coverage(ctx.projectId);
    expect(coverage.gaps.personasWithUnknownRole).toEqual([
      {
        number: lea.number,
        name: "Léa",
        alephaRole: "manager and auditor",
      },
    ]);
  });

  it("bounds the attributes to 20 keys", async ({ expect }) => {
    const member = await ctx.seat("member");
    const ok = await create(member, { attributes: { plan: "pro" } });
    expect(ok.attributes).toEqual({ plan: "pro" });

    const many = Object.fromEntries(
      Array.from({ length: 21 }, (_, i) => [`k${i}`, "v"]),
    );
    expect(await ctx.statusOf(create(member, { attributes: many }))).toBe(400);
  });

  it("signs in with its demo account, or a default .invalid address", async ({
    expect,
  }) => {
    const member = await ctx.seat("member");
    const slug = (await ctx.alepha
      .inject(Rows)
      .projects.findById(ctx.projectId))!.slug;
    const lea = await create(member, { demoAccount: "Lea@Acme.test" });
    expect(lea.signInEmail).toBe("lea@acme.test");
    const paul = await create(member, { name: "Paul" });
    expect(paul.signInEmail).toBe(
      `persona-${paul.number}.${slug}@personas.invalid`,
    );
  });

  it("stores an uploaded picture with a short hash of its bytes, and refuses a non-image", async ({
    expect,
  }) => {
    const member = await ctx.seat("member");
    const lea = await create(member, {});
    const png = new File(
      [new Uint8Array([137, 80, 78, 71, 1, 2, 3])],
      "a.png",
      {
        type: "image/png",
      },
    );
    const saved = (
      await api.uploadPersonaAvatar.fetch(
        { params: { id: lea.id }, body: { file: png } },
        ctx.as(member),
      )
    ).data;
    expect(saved.avatarFileId).toBeTruthy();
    expect(saved.avatarHash).toMatch(/^[0-9a-f]{16}$/);

    const text = new File(["hello"], "a.txt", { type: "text/plain" });
    expect(
      await ctx.statusOf(
        api.uploadPersonaAvatar.fetch(
          { params: { id: lea.id }, body: { file: text } },
          ctx.as(member),
        ),
      ),
    ).toBe(400);

    const cleared = (
      await api.deletePersonaAvatar.fetch(
        { params: { id: lea.id } },
        ctx.as(member),
      )
    ).data;
    expect(cleared.avatarFileId).toBeUndefined();
  });
});
