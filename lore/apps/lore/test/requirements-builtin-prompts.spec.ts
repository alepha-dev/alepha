import { execFileSync } from "node:child_process";

import { ProjectCapabilityController } from "@lore/core/api";
import {
  PersonaController,
  RequirementController,
  RunController,
  UseCaseController,
} from "@lore/plan-requirements/api";
import { EpicController } from "@lore/plan/api";
import { PromptController } from "@lore/prompts/api";
import { FolioController } from "@lore/remember/api";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type RequirementsProject,
  requirementsProject,
} from "./fixtures/requirementsProject.ts";

/**
 * Requirements' built-ins on the prompts registry (#Q4343): the Verify
 * dialog's six kinds as one-shot prompts a project can run and pin, each
 * filled from its use case, persona, requirement, folio or epic.
 */
describe("Requirements built-in prompts", () => {
  let ctx: RequirementsProject;
  let prompts: PromptController;
  let persona: { id: number };

  const NAMES = [
    "test-use-case",
    "test-persona",
    "test-persona-stale",
    "test-stale-use-cases",
    "write-use-case-spec",
    "prepare-use-case-demo",
    "explore-as-persona",
    "import-specification",
    "draft-use-cases",
    "draft-epic-use-cases",
  ];

  beforeEach(async () => {
    ctx = await requirementsProject();
    prompts = ctx.alepha.inject(PromptController);
    const as = ctx.as(ctx.owner);
    const params = { projectId: ctx.projectId };
    persona = (
      await ctx.alepha.inject(PersonaController).createPersona.fetch(
        {
          params,
          body: {
            name: "Léa",
            role: "Shop manager",
            demoAccount: "lea@acme.test",
          },
        },
        as,
      )
    ).data;
    await ctx.alepha.inject(UseCaseController).createUseCase.fetch(
      {
        params,
        body: {
          title: "Create a promo code",
          actors: [{ personaId: 1 }],
          steps: [
            { actorPersonaId: 1, text: "Opens Promotions" },
            { text: "Lists the code" },
          ],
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
      as,
    );
    await ctx.alepha
      .inject(RequirementController)
      .createRequirement.fetch(
        { params, body: { statement: "Promo codes expire" } },
        as,
      );
    await ctx.alepha
      .inject(EpicController)
      .createEpic.fetch({ params, body: { title: "Promotions" } }, as);
  });

  afterEach(async () => {
    await ctx.alepha.stop();
  });

  const render = async (name: string, args: Record<string, string>) =>
    (
      await prompts.renderPrompt.run(
        { params: { projectId: ctx.projectId, name }, body: { args } },
        { user: { id: ctx.owner, roles: ["user"] } as never },
      )
    ).text;

  it("lists the ten built-ins after Plan's, one-shot, each with its arg", async ({
    expect,
  }) => {
    const items = (
      await prompts.listPrompts.run(
        { params: { projectId: ctx.projectId } },
        { user: { id: ctx.owner, roles: ["user"] } as never },
      )
    ).items;
    const names = items.map((it) => it.name);
    const start = names.indexOf(NAMES[0]!);
    expect(start).toBeGreaterThan(0);
    expect(names.slice(start, start + NAMES.length)).toEqual(NAMES);
    const byName = Object.fromEntries(items.map((it) => [it.name, it]));
    expect(byName["test-use-case"]!.args).toEqual([
      {
        name: "useCase",
        type: "useCase",
        accepts: ["draft", "ready", "validated"],
      },
    ]);
    expect(byName["import-specification"]!.args).toEqual([
      { name: "folio", type: "folio" },
    ]);
    // A persona's test takes the persona; the stale flag is in its name
    // (#Q4752), and the project's stale use cases take no arg.
    for (const name of ["test-persona", "test-persona-stale"]) {
      expect(byName[name]!.args).toEqual([
        { name: "persona", type: "persona" },
      ]);
    }
    expect(byName["test-stale-use-cases"]!.args).toEqual([]);
    for (const name of NAMES) {
      expect(byName[name]!.text).not.toContain("ask for");
    }
  });

  it("registers the use case, persona and requirement views and the use case and requirement lists as pinnable pages, and pins each built-in to the view its item fills (#Q4412, #Q4752)", async ({
    expect,
  }) => {
    const answer = await prompts.listPrompts.run(
      { params: { projectId: ctx.projectId } },
      { user: { id: ctx.owner, roles: ["user"] } as never },
    );
    const pages = new Map(answer.pages.map((it) => [it.key, it]));
    expect(pages.get("use-cases")?.gives).toBeUndefined();
    expect(pages.get("requirements")?.gives).toBeUndefined();
    expect(pages.get("use-case")?.gives).toBe("useCase");
    expect(pages.get("persona")?.gives).toBe("persona");
    expect(pages.get("requirement")?.gives).toBe("requirement");
    const pins = Object.fromEntries(
      answer.items.map((it) => [it.name, it.pins]),
    );
    expect(pins).toMatchObject({
      "test-use-case": ["use-case"],
      "test-persona": ["persona"],
      "test-persona-stale": ["persona"],
      "test-stale-use-cases": ["use-cases"],
      "write-use-case-spec": ["use-case"],
      "prepare-use-case-demo": ["use-case"],
      "explore-as-persona": ["persona"],
      "draft-use-cases": ["requirement"],
      "draft-epic-use-cases": ["epic"],
      // No folio view is pinnable: the requirements list, whose run dialog
      // asks the folio.
      "import-specification": ["requirements"],
    });
  });

  it("fills a pinned run's useCase arg from the value the Use case view gives, its number", async ({
    expect,
  }) => {
    // What `PinnedPromptsButton` on the use case page passes: the number.
    const text = await render("test-use-case", { useCase: "1" });
    expect(text).toContain('use case #U1, "Create a promo code"');
  });

  it("leaves them out of a project with Requirements off", async ({
    expect,
  }) => {
    const off = await requirementsProject({ requirements: false });
    try {
      const answer = await off.alepha
        .inject(PromptController)
        .listPrompts.run(
          { params: { projectId: off.projectId } },
          { user: { id: off.owner, roles: ["user"] } as never },
        );
      const names = answer.items.map((it) => it.name);
      for (const name of NAMES) expect(names).not.toContain(name);
      // Nor are their pages offered to pin a prompt to (#Q4412).
      const pages = answer.pages.map((it) => it.key);
      for (const page of [
        "requirements",
        "use-cases",
        "use-case",
        "persona",
        "requirement",
      ]) {
        expect(pages).not.toContain(page);
      }
      // And a pin to one of them is refused.
      await expect(
        off.alepha.inject(PromptController).updatePrompt.run(
          {
            params: { projectId: off.projectId, name: "weekly-status" },
            body: { pins: ["use-case"] },
          },
          { user: { id: off.owner, roles: ["user"] } as never },
        ),
      ).rejects.toThrow("No page 'use-case' to pin a prompt to");
    } finally {
      await off.alepha.stop();
    }
  });

  it("offers none of them with Requirements on and Prompts off (#Q4753)", async ({
    expect,
  }) => {
    await ctx.alepha.inject(ProjectCapabilityController).setCapability.fetch(
      {
        params: { projectId: ctx.projectId, key: "prompts" },
        body: { enabled: false, options: {} },
      },
      ctx.as(ctx.owner),
    );
    // Each call made when awaited, so no rejection is left unhandled.
    const calls = [
      () =>
        prompts.listPrompts.fetch(
          { params: { projectId: ctx.projectId } },
          ctx.as(ctx.owner),
        ),
      () =>
        prompts.renderPrompt.fetch(
          {
            params: { projectId: ctx.projectId, name: "test-use-case" },
            body: { args: { useCase: "1" } },
          },
          ctx.as(ctx.owner),
        ),
    ];
    for (const call of calls) {
      await expect(call()).rejects.toThrow(/prompts/i);
    }
  });

  it("fills a use case's scenario and persona, and plays a local build signed in by the picker or the POST fallback, never a ticket or a password (#Q4751)", async ({
    expect,
  }) => {
    const text = await render("test-use-case", { useCase: "#U1" });
    expect(text).toContain('use case #U1, "Create a promo code"');
    expect(text).toContain("1. Léa: Opens Promotions");
    expect(text).toContain(
      "C1 (e2e): Given a product, when she creates a code, then it is listed",
    );
    expect(text).toContain("As: #A1 Léa (Shop manager)");
    // A local build, never a deployed copy nor a ticket.
    expect(text).not.toContain("persona_signin_url");
    expect(text).not.toContain("app_instance_list");
    expect(text).not.toContain("_lore/persona?ticket=");
    expect(text).toContain("Start the built server (not a dev server)");
    expect(text).toContain("never production and never a deployed copy");
    expect(text).toContain("Never type a password and never sign up");
    // The picker first, then the POST fallback with the persona's id.
    expect(text).toContain("persona picker (`AlephaLorePersonaCards`)");
    expect(text).toContain("to `/_lore/persona`, with `persona` the id above");
    expect(text).toContain(`- #A1 Léa: persona id "${persona.id}"`);
    // Both refusals end not_run with a reason.
    expect(text).toContain(
      '`not_run`, with the reason "the app does not install @alepha/lore/personas"',
    );
    expect(text).toContain("If it answers a conflict");
    // The run records no copy, and names the build it played.
    expect(text).toContain("no app and no env");
    expect(text).toContain("its branch or ref and its commit");
    // A run plays the app in a browser when the host has one (#Q4429).
    expect(text).toContain("Play it in a real browser");
    expect(text).toContain("`command -v playwright-cli`");
    expect(text).toContain("number 1");

    const spec = await render("write-use-case-spec", { useCase: "1" });
    // It files its quest and works on the run's b/<job>, a branch the
    // Lander discovers, never a u/<n> nothing lands (#Q5789). Pasted into a
    // primary checkout, it cuts one and names it to quest_accept (#Q6368).
    expect(spec).toContain("file the run's quest");
    expect(spec).not.toContain("`accept: true`");
    expect(spec).toContain("(on the run's branch `b/<job>`)");
    expect(spec).toContain("do not cut or rename the branch");
    expect(spec).toContain("cut from the latest main and named `b/`");
    expect(spec).toContain("`quest_accept` the quest with that branch");
    expect(spec).toContain("`quest_complete` the quest");
    expect(spec).not.toContain("u/1");
    const specPrompt = await prompts.getPrompt.run(
      { params: { projectId: ctx.projectId, name: "write-use-case-spec" } },
      { user: { id: ctx.owner, roles: ["user"] } as never },
    );
    expect(specPrompt.branch).toBe("batch");
    expect(spec).toContain("tagged `@U1`");
    // It signs in with the fixture, never an account of its own (#Q4602).
    expect(spec).toContain(
      "`loginAs` fixture of `@alepha/lore/playwright/fixtures`",
    );
    expect(spec).not.toContain("an account the test creates itself");
    // It lands like every work prompt: a sub-agent review, local verify,
    // and the merge left to Lore's landing run (Quest Flow).
    expect(spec).toContain("start a sub-agent to review the branch");
    expect(spec).toContain("leave the merge to Lore's landing run");
    expect(spec).toContain("alepha verify");
    expect(spec).not.toContain("gh pr merge");
    expect(spec).not.toContain("waits for review:");
    expect(spec).not.toContain("lets an agent do so");
    const demo = await render("prepare-use-case-demo", { useCase: "1" }).catch(
      (error: Error) => error.message,
    );
    // A draft use case is not one to demo.
    expect(demo).toMatch(/draft/);
  });

  it("fills a persona, a folio, a requirement and an epic", async ({
    expect,
  }) => {
    const explore = await render("explore-as-persona", { persona: "A1" });
    expect(explore).toContain('persona #A1, "Léa"');
    expect(explore).toContain("- #U1 Create a promo code");
    expect(explore).toContain(`- #A1 Léa: persona id "${persona.id}"`);
    expect(explore).toContain("export LORE_PERSONA_MODE='local'");
    expect(explore).not.toContain("persona_signin_url");

    const folio = (
      await ctx.alepha.inject(FolioController).create.fetch(
        {
          body: {
            projectId: ctx.projectId,
            title: "Specification",
            content: "## 3.2 Codes",
          },
        },
        ctx.as(ctx.owner),
      )
    ).data;
    const imported = await render("import-specification", {
      folio: String(folio.shortId),
    });
    expect(imported).toContain(`"Specification"`);
    expect(imported).toContain(`shortId ${folio.shortId}`);

    const draft = await render("draft-use-cases", { requirement: "1" });
    expect(draft).toContain('"Promo codes expire"');
    expect(draft).toContain("Nothing yet.");
    expect(draft).toContain("`requirement_get`, number 1");

    const epic = await render("draft-epic-use-cases", { epic: "1" });
    expect(epic).toContain('epic #E1, "Promotions"');
    expect(epic).toContain("`epic_get`, number 1");
  });
  describe("a persona's and the project's stale use cases (#Q4752)", () => {
    /**
     * A second persona and a second use case both play, and a run of #U1
     * its scenario then moved past: #U1 is stale, #U2 never ran.
     */
    const stage = async () => {
      const params = { projectId: ctx.projectId };
      const as = ctx.as(ctx.owner);
      const marc = (
        await ctx.alepha
          .inject(PersonaController)
          .createPersona.fetch({ params, body: { name: "Marc" } }, as)
      ).data;
      await ctx.alepha.inject(UseCaseController).createUseCase.fetch(
        {
          params,
          body: {
            title: "Redeem a code",
            actors: [{ personaId: persona.id }, { personaId: marc.id }],
            steps: [{ actorPersonaId: marc.id, text: "Types the code" }],
            criteria: [{ text: "The total drops" }],
          },
        },
        as,
      );
      await ctx.alepha.inject(RunController).recordUseCaseRun.fetch(
        {
          params,
          body: {
            useCaseNumber: 1,
            by: "agent",
            results: [{ key: "C1", result: "passed" }],
          },
        },
        as,
      );
      const one = (
        await ctx.alepha
          .inject(UseCaseController)
          .getUseCaseByNumber.fetch({ params: { ...params, number: 1 } }, as)
      ).data;
      await ctx.alepha.inject(UseCaseController).updateUseCase.fetch(
        {
          params: { id: one.id },
          body: {
            criteria: [{ key: "C1", text: "It is listed" }, { text: "New" }],
          },
        },
        as,
      );
      return { marc };
    };

    it("test-persona plays every use case the persona acts in, one run each, with every actor in the env block", async ({
      expect,
    }) => {
      const { marc } = await stage();
      const text = await render("test-persona", { persona: "1" });
      expect(text).toContain('every use case persona #A1, "Léa", acts in');
      expect(text).toContain("### #U1 Create a promo code (stale)");
      expect(text).toContain("### #U2 Redeem a code");
      expect(text).toContain("As: #A1 Léa, #A2 Marc");
      expect(text).toContain("1. Marc: Types the code");
      expect(text).toContain("Record ONE run per use case");
      expect(text).toContain(`- #A1 Léa: persona id "${persona.id}"`);
      expect(text).toContain(`- #A2 Marc: persona id "${marc.id}"`);
      expect(text).toContain("export LORE_PERSONA_MODE='local'");
      expect(text).not.toContain("persona_signin_url");
      expect(text).not.toContain("{{");
    });

    it("test-persona-stale plays only the stale ones", async ({ expect }) => {
      expect(await render("test-persona-stale", { persona: "1" })).toContain(
        "None: there is nothing to play.",
      );
      await stage();
      const text = await render("test-persona-stale", { persona: "1" });
      expect(text).toContain('the stale use cases persona #A1, "Léa", acts in');
      expect(text).toContain("### #U1 Create a promo code (stale)");
      expect(text).not.toContain("#U2 Redeem a code");
    });

    it("test-stale-use-cases takes no arg and fills the project's stale use cases and their env block at each render", async ({
      expect,
    }) => {
      await stage();
      const text = await render("test-stale-use-cases", {});
      expect(text).toContain('every stale use case of the Lore project "Acme"');
      expect(text).toContain("### #U1 Create a promo code (stale)");
      expect(text).not.toContain("#U2 Redeem a code");
      expect(text).toContain(`- #A1 Léa: persona id "${persona.id}"`);
      expect(text).not.toContain("#A2 Marc");
      expect(text).not.toContain("{{");
      const again = await render("test-stale-use-cases", {});
      const secret = (it: string) =>
        /export APP_SECRET='([^']+)'/.exec(it)?.[1];
      expect(secret(again)).toBeDefined();
      expect(secret(again)).not.toBe(secret(text));
    });
  });

  describe("the env block of a local build (#Q4751)", () => {
    /**
     * The `sh` fence of a rendered prompt, as a shell runs it.
     */
    const blockOf = (text: string) => {
      const match = /```sh\n([\s\S]*?)\n```/.exec(text);
      if (!match) throw new Error("No env block in the prompt");
      return match[1]!;
    };

    /**
     * What the variables read once a POSIX shell ran the block.
     */
    const run = (block: string) =>
      JSON.parse(
        execFileSync(
          "sh",
          [
            "-c",
            `${block}\nnode -e 'process.stdout.write(JSON.stringify(process.env))'`,
          ],
          { encoding: "utf8", env: { PATH: process.env.PATH } },
        ),
      ) as Record<string, string>;

    it("carries throwaway secrets drawn at each render, 127.0.0.1, local mode, the played personas without avatar, and an empty site gate", async ({
      expect,
    }) => {
      const first = blockOf(await render("test-use-case", { useCase: "1" }));
      const second = blockOf(await render("test-use-case", { useCase: "1" }));
      const env = run(first);
      const again = run(second);

      expect(env.SERVER_HOST).toBe("127.0.0.1");
      expect(Number(env.SERVER_PORT)).toBeGreaterThanOrEqual(20_000);
      expect(env.LORE_PERSONA_MODE).toBe("local");
      expect(env.APP_SECRET!.length).toBeGreaterThanOrEqual(32);
      expect(env.LORE_PERSONA_KEY!.length).toBeGreaterThanOrEqual(32);
      expect(again.APP_SECRET).not.toBe(env.APP_SECRET);
      expect(again.LORE_PERSONA_KEY).not.toBe(env.LORE_PERSONA_KEY);
      expect(env.SITE_GATE_USERNAME).toBe("");
      expect(env.SITE_GATE_PASSWORD).toBe("");

      const snapshot = JSON.parse(env.LORE_PERSONAS!);
      expect(snapshot).toEqual({
        v: 1,
        personas: [
          {
            id: String(persona.id),
            number: 1,
            name: "Léa",
            title: "Shop manager",
            email: "lea@acme.test",
          },
        ],
      });
      // No ticket is ever minted for a local run.
      expect(first).not.toContain("ticket");
    });

    it("keeps a persona name with an apostrophe whole through the shell, and posts its id", async ({
      expect,
    }) => {
      const obrien = (
        await ctx.alepha.inject(PersonaController).createPersona.fetch(
          {
            params: { projectId: ctx.projectId },
            body: { name: "Seán O'Brien", role: 'Buyer\'s "lead"' },
          },
          ctx.as(ctx.owner),
        )
      ).data;
      const text = await render("explore-as-persona", {
        persona: String(obrien.number),
      });
      const env = run(blockOf(text));
      const [entry] = JSON.parse(env.LORE_PERSONAS!).personas;
      expect(entry.name).toBe("Seán O'Brien");
      expect(entry.title).toBe('Buyer\'s "lead"');
      expect(entry.id).toBe(String(obrien.id));
      expect(text).toContain(
        `- #A${obrien.number} Seán O'Brien: persona id "${obrien.id}"`,
      );
    });
  });
});
