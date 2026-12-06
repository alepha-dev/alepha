import { PersonaTicketCodec } from "@alepha/lore/personas";
import { ProjectCapabilityController } from "@lore/core/api";
import {
  PersonaController,
  PersonaInsightController,
  RequirementsPromptController,
  RunController,
  UseCaseController,
} from "@lore/plan-requirements/api";
import { personaTickets } from "@lore/plan-requirements/schemas";
import { AppController, AppSecretService } from "@lore/ship/api";
import { appInstances, deployments } from "@lore/ship/schemas";
import { AuditService } from "alepha/api/audits";
import { DateTimeProvider } from "alepha/datetime";
import { $repository } from "alepha/orm";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type RequirementsProject,
  requirementsProject,
} from "./fixtures/requirementsProject.ts";

class Rows {
  public readonly copies = $repository(appInstances);
  public readonly deployments = $repository(deployments);
  public readonly tickets = $repository(personaTickets);
}

/**
 * Lore mints persona tickets (#Q4599): for a member, on a copy whose mode is
 * on, shipped and (on production) confirmed; recorded and audited; signed
 * with the copy's key, so the copy's own module accepts them.
 */
describe("persona sign-in tickets", () => {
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
  });

  afterEach(async () => {
    await ctx.alepha.stop();
  });

  const copy = async (env = "staging", mode: "off" | "agents" = "agents") => {
    const made = (
      await ctx.alepha.inject(AppController).createApp.fetch(
        {
          params: { projectId: ctx.projectId },
          body: { app: "shop", env, url: `https://${env}.shop.example` },
        },
        ctx.as(ctx.owner),
      )
    ).data;
    if (mode !== "off") {
      await ctx.alepha.inject(AppController).updateApp.fetch(
        {
          params: { projectId: ctx.projectId, app: "shop", env },
          body: {
            personaMode: mode,
            ...(env === "production" ? { confirmProduction: true } : {}),
          },
        },
        ctx.as(ctx.owner),
      );
    }
    return made;
  };

  const shipped = async (instanceId: string, mode: "agents" | "off") =>
    await ctx.alepha.inject(Rows).deployments.create({
      projectId: ctx.projectId,
      instanceId,
      app: "shop",
      tag: "1.0.0",
      sha256: "a".repeat(64),
      status: "succeeded",
      personaMode: mode,
    });

  const persona = async (env = "staging", name = "Léa Martin") =>
    (
      await ctx.alepha.inject(PersonaController).createPersona.fetch(
        {
          params: { projectId: ctx.projectId },
          body: {
            name,
            role: "Shop manager",
            environmentApp: "shop",
            environmentEnv: env,
          },
        },
        ctx.as(ctx.owner),
      )
    ).data;

  const mint = (user: string, number: number, body = {}) =>
    ctx.alepha
      .inject(PersonaController)
      .signInAsPersona.fetch(
        { params: { projectId: ctx.projectId, number }, body },
        ctx.as(user),
      );

  it("mints a ticket a member can open, signed with the copy's key, recorded and audited", async ({
    expect,
  }) => {
    const member = await ctx.seat("member");
    const made = await copy();
    await shipped(made.id, "agents");
    const lea = await persona();

    const res = await mint(member, lea.number, { redirect: "/orders" });
    expect(res.data.url).toMatch(
      /^https:\/\/staging\.shop\.example\/_lore\/persona\?ticket=/,
    );

    const key = (await ctx.alepha
      .inject(AppSecretService)
      .openManaged(made.id, "LORE_PERSONA_KEY")) as string;
    const token = decodeURIComponent(res.data.url.split("ticket=")[1]!);
    const now = Math.floor(
      ctx.alepha.inject(DateTimeProvider).nowMillis() / 1000,
    );
    const verified = await new PersonaTicketCodec().verify(token, key, now);
    expect(verified.ok).toBe(true);
    if (!verified.ok) return;
    expect(verified.ticket.persona).toMatchObject({
      id: String(lea.id),
      name: "Léa Martin",
      title: "Shop manager",
    });
    expect(verified.ticket.redirect).toBe("/orders");
    expect(verified.ticket.exp - verified.ticket.iat).toBe(60);

    const rows = await ctx.alepha.inject(Rows).tickets.findMany({});
    expect(rows).toEqual([
      expect.objectContaining({
        personaId: lea.id,
        instanceId: made.id,
        callerId: member,
        jti: verified.ticket.jti,
      }),
    ]);
    const audits = await ctx.alepha
      .inject(AuditService)
      .find({ type: "persona" });
    expect(audits.content.some((it) => it.action === "signin")).toBe(true);
    // The ticket itself is in no audit.
    expect(JSON.stringify(audits.content)).not.toContain(token);
  });

  it("refuses an off copy, a copy not deployed since, and an unconfirmed production copy", async ({
    expect,
  }) => {
    const member = await ctx.seat("member");
    await copy("staging", "off");
    const lea = await persona();
    await expect(mint(member, lea.number)).rejects.toThrow(/sign-in is off/);

    const prod = await copy("production");
    const paul = await persona("production", "Paul");
    await expect(mint(member, paul.number)).rejects.toThrow(
      /not been deployed since/,
    );
    await shipped(prod.id, "agents");
    expect((await mint(member, paul.number)).data.env).toBe("production");

    // The mode off and on again renews the key: the copy does not hold the
    // new one until it is deployed, so no ticket is minted with it.
    await ctx.alepha.inject(DateTimeProvider).travel(5, "seconds");
    for (const personaMode of ["off", "agents"] as const) {
      await ctx.alepha.inject(AppController).updateApp.fetch(
        {
          params: { projectId: ctx.projectId, app: "shop", env: "production" },
          body: { personaMode, confirmProduction: true },
        },
        ctx.as(ctx.owner),
      );
    }
    await expect(mint(member, paul.number)).rejects.toThrow(/key was renewed/);
    await shipped(prod.id, "agents");
    expect((await mint(member, paul.number)).data.env).toBe("production");

    // The confirmation gone: refused.
    await ctx.alepha
      .inject(Rows)
      .copies.updateById(prod.id, { personaModeConfirmed: null } as never);
    await expect(mint(member, paul.number)).rejects.toThrow(/not confirmed/);
  });

  it("makes Open as sign in where the copy allows it, and open the bare address elsewhere", async ({
    expect,
  }) => {
    const member = await ctx.seat("member");
    const made = await copy();
    const lea = await persona();
    const appCopy = () =>
      ctx.alepha
        .inject(PersonaInsightController)
        .getPersonaAppCopy.fetch(
          { params: { projectId: ctx.projectId, number: lea.number } },
          ctx.as(member),
        );
    expect((await appCopy()).data).toMatchObject({
      state: "ready",
      signIn: false,
    });
    await shipped(made.id, "agents");
    expect((await appCopy()).data).toMatchObject({
      state: "ready",
      signIn: true,
      url: "https://staging.shop.example",
    });
  });

  describe("agents (#Q4601)", () => {
    const useCase = async (personaId: number) =>
      await ctx.alepha.inject(UseCaseController).createUseCase.fetch(
        {
          params: { projectId: ctx.projectId },
          body: {
            title: "Create a promo code",
            actors: [{ personaId }],
            steps: [{ actorPersonaId: personaId, text: "Opens Promotions" }],
            criteria: [
              {
                givenText: "a product",
                whenText: "she creates a code",
                thenText: "it is listed",
                method: "e2e",
              },
            ],
          },
        },
        ctx.as(ctx.owner),
      );

    const prompt = async (app: string, env: string) =>
      (
        await ctx.alepha
          .inject(RequirementsPromptController)
          .renderRequirementsPrompt.fetch(
            {
              params: { projectId: ctx.projectId },
              query: {
                kind: "useCaseTest",
                useCaseNumber: 1,
                app,
                env,
              } as never,
            },
            ctx.as(ctx.owner),
          )
      ).data.prompt;

    it("sends the agent to persona_signin_url on a ready copy, with no ticket in the prompt", async ({
      expect,
    }) => {
      const made = await copy();
      await shipped(made.id, "agents");
      const lea = await persona();
      await useCase(lea.id);

      const text = await prompt("shop", "staging");
      expect(text).toContain(
        "Sign in as Léa Martin with `persona_signin_url` (project_name",
      );
      expect(text).toContain(
        `number ${lea.number}, app "shop", env "staging")`,
      );
      expect(text).toContain("Never type a password, never sign up");
      expect(text).not.toContain("ticket=");
      // Rendering the prompt minted nothing.
      expect(await ctx.alepha.inject(Rows).tickets.findMany({})).toEqual([]);
    });

    it("keeps not_run, with the reason, for a copy whose sign-in is off", async ({
      expect,
    }) => {
      await copy("staging", "off");
      const lea = await persona();
      await useCase(lea.id);
      expect(await prompt("shop", "staging")).toContain(
        'is not_run, with the reason "persona sign-in is off on shop/staging"',
      );
    });

    it("links a recorded run to the ticket minted for the same caller, persona and copy", async ({
      expect,
    }) => {
      const member = await ctx.seat("member");
      const made = await copy();
      await shipped(made.id, "agents");
      const lea = await persona();
      await useCase(lea.id);
      await mint(member, lea.number);
      const [ticket] = await ctx.alepha.inject(Rows).tickets.findMany({});

      const record = (user: string, env = "staging") =>
        ctx.alepha.inject(RunController).recordUseCaseRun.fetch(
          {
            params: { projectId: ctx.projectId },
            body: {
              useCaseNumber: 1,
              by: "agent",
              app: "shop",
              env,
              results: [{ key: "C1", result: "passed" }],
            },
          },
          ctx.as(user),
        );
      const linked = (await record(member)).data.run;
      expect(linked.signInTicketId).toBe(ticket!.id);
      expect(linked.signInPersonaId).toBe(lea.id);

      // Another caller's run is not linked to this member's ticket.
      const other = (await record(ctx.owner)).data.run;
      expect(other.signInTicketId).toBeUndefined();

      // A run naming no copy played a local build (#Q4751): it signs in
      // with no ticket, so none is linked, even this member's own.
      const local = (
        await ctx.alepha.inject(RunController).recordUseCaseRun.fetch(
          {
            params: { projectId: ctx.projectId },
            body: {
              useCaseNumber: 1,
              by: "agent",
              note: "main 04bf57f",
              results: [{ key: "C1", result: "passed" }],
            },
          },
          ctx.as(member),
        )
      ).data.run;
      expect(local.signInTicketId).toBeUndefined();
    });
  });
});
