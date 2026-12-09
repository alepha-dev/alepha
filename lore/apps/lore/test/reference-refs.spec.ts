import {
  PersonaController,
  RequirementController,
  UseCaseController,
} from "@lore/plan-requirements/api";
import { QuestController } from "@lore/plan/api";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type RequirementsProject,
  requirementsProject,
} from "./fixtures/requirementsProject.ts";

/**
 * The refs actions a `[[...]]` link and the `[[` picker read (#Q4817): two
 * columns a row, the numbers a body names or every row, never the full
 * resource. A quest page used to fetch every kind's whole list, about
 * 1.2 MB of JSON on a real project, to draw a handful of links.
 */
describe("reference refs actions", () => {
  let ctx: RequirementsProject;

  beforeEach(async () => {
    ctx = await requirementsProject();
  });

  afterEach(async () => {
    await ctx.alepha.stop();
  });

  const params = () => ({ projectId: ctx.projectId });

  it("read personas, use cases and requirements by number, or all of them", async ({
    expect,
  }) => {
    const personas = ctx.alepha.inject(PersonaController);
    const useCases = ctx.alepha.inject(UseCaseController);
    const requirements = ctx.alepha.inject(RequirementController);
    const as = ctx.as(ctx.owner);

    for (const name of ["Lea", "Paul", "Ines"]) {
      await personas.createPersona.fetch(
        { params: params(), body: { name } },
        as,
      );
    }
    for (const title of ["Check out", "Refund"]) {
      await useCases.createUseCase.fetch(
        { params: params(), body: { title } },
        as,
      );
    }
    await requirements.createRequirement.fetch(
      { params: params(), body: { statement: "Orders are created" } },
      as,
    );

    const named = await personas.getPersonaRefs.fetch(
      { params: params(), query: { numbers: "3,1,x,1" } },
      as,
    );
    expect(named.data).toEqual([
      { number: 1, title: "Lea" },
      { number: 3, title: "Ines" },
    ]);

    const everyUseCase = await useCases.getUseCaseRefs.fetch(
      { params: params(), query: {} },
      as,
    );
    expect(everyUseCase.data).toEqual([
      { number: 1, title: "Check out" },
      { number: 2, title: "Refund" },
    ]);

    const requirement = await requirements.getRequirementRefs.fetch(
      { params: params(), query: { numbers: "1" } },
      as,
    );
    expect(requirement.data).toEqual([
      { number: 1, title: "Orders are created" },
    ]);

    // Nothing readable named reads nothing, not everything.
    const none = await personas.getPersonaRefs.fetch(
      { params: params(), query: { numbers: "x,-2" } },
      as,
    );
    expect(none.data).toEqual([]);
  });

  it("listQuestRefs without numbers is the picker's page: recent first, two columns", async ({
    expect,
  }) => {
    const quests = ctx.alepha.inject(QuestController);
    const as = ctx.as(ctx.owner);
    for (const title of ["First", "Second", "Third"]) {
      await quests.createQuest.fetch(
        {
          body: {
            projectId: ctx.projectId,
            title,
            area: "web",
            priority: "medium",
          },
        },
        as,
      );
    }

    const page = await quests.listQuestRefs.fetch(
      { params: params(), query: {} },
      as,
    );
    expect(page.data.map((q) => q.title)).toEqual(["Third", "Second", "First"]);
    expect(Object.keys(page.data[0]).sort()).toEqual(["shortId", "title"]);

    const named = await quests.listQuestRefs.fetch(
      { params: params(), query: { shortIds: "2" } },
      as,
    );
    expect(named.data).toEqual([{ shortId: 2, title: "Second" }]);
  });
});
