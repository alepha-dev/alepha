import { ProjectController } from "@lore/core/api";
import { CapabilityRegistry } from "@lore/core/schemas";
import {
  RequirementController,
  RequirementCoverageController,
  UseCaseController,
} from "@lore/plan-requirements/api";
import {
  requirements,
  useCaseCriteria,
  useCases,
} from "@lore/plan-requirements/schemas";
import { RuntimeRulesProvider, RuntimeViolationRecorder } from "alepha";
import { $repository } from "alepha/orm";
import { afterEach, describe, it } from "vitest";

import {
  type RequirementsProject,
  requirementsProject,
} from "./fixtures/requirementsProject.ts";

class CriteriaRepos {
  requirements = $repository(requirements);
  useCases = $repository(useCases);
  criteria = $repository(useCaseCriteria);
}

/**
 * Regression guard for #Q5563: `RequirementCoverageService.coverage` must not
 * run a global unscoped `use_case_criteria` scan (`db.unbounded-read`) when
 * linked criteria exceed 1,000 rows across projects or within one project.
 */
describe("RequirementCoverageService.coverage bounded reads (#Q5563)", () => {
  let ctx: RequirementsProject;

  afterEach(async () => {
    await ctx?.alepha.stop();
  });

  it("passes RuntimeViolationRecorder.expectNone when linked use_case_criteria exceed 1,000 rows and reports useCasesWithoutRequirement accurately", async ({
    expect,
  }) => {
    ctx = await requirementsProject({
      probes: [CriteriaRepos, RuntimeViolationRecorder],
    });
    const repos = ctx.alepha.inject(CriteriaRepos);
    const violations = ctx.alepha.inject(RuntimeViolationRecorder);
    ctx.alepha.inject(RuntimeRulesProvider).options.coldStart = false;

    const as = ctx.as(ctx.owner);
    const projects = ctx.alepha.inject(ProjectController);
    const capabilities = ctx.alepha.inject(CapabilityRegistry);
    const requirementApi = ctx.alepha.inject(RequirementController);
    const useCaseApi = ctx.alepha.inject(UseCaseController);
    const coverageApi = ctx.alepha.inject(RequirementCoverageController);

    // Create a second project holding >1,000 linked criteria to prove coverage
    // on project A never runs a cross-project scan, and coverage on project B
    // itself also stays bounded via keyset pagination.
    const projectB = (
      await projects.createProject.fetch(
        {
          body: {
            title: "Other Project",
            capabilities: capabilities.all().map((it) =>
              it.key === "plan"
                ? {
                    key: it.key,
                    options: {
                      epics: true,
                      releases: true,
                      requirements: true,
                    },
                  }
                : { key: it.key },
            ),
          } as never,
        },
        as,
      )
    ).data.id;

    const reqB = await repos.requirements.create({
      projectId: projectB,
      number: 1,
      statement: "Project B requirement",
    });
    const ucB = await repos.useCases.create({
      projectId: projectB,
      number: 1,
      title: "Project B heavy use case",
      criterionSeq: 1100,
    });
    const CHUNK = 250;
    const totalLinked = 1100;
    const criteriaRows = Array.from({ length: totalLinked }, (_, i) => ({
      useCaseId: ucB.id,
      key: `C${i + 1}`,
      position: i + 1,
      text: `Criterion ${i + 1}`,
      requirementId: reqB.id,
    }));
    for (let i = 0; i < criteriaRows.length; i += CHUNK) {
      await repos.criteria.createMany(criteriaRows.slice(i, i + CHUNK));
    }

    // Seed project A with one linked live use case, one unlinked live use case,
    // and one deprecated unlinked use case.
    const reqA = (
      await requirementApi.createRequirement.fetch(
        {
          params: { projectId: ctx.projectId },
          body: { statement: "Checkout succeeds", priority: "must" },
        },
        as,
      )
    ).data;
    const linkedUc = (
      await useCaseApi.createUseCase.fetch(
        {
          params: { projectId: ctx.projectId },
          body: {
            title: "Complete checkout",
            criteria: [{ text: "Order is confirmed" }],
          } as never,
        },
        as,
      )
    ).data;
    await requirementApi.linkCriterion.fetch(
      {
        params: { projectId: ctx.projectId },
        body: {
          useCaseNumber: linkedUc.number,
          criterionKey: "C1",
          requirementNumber: reqA.number,
        },
      },
      as,
    );
    const unlinkedUc = (
      await useCaseApi.createUseCase.fetch(
        {
          params: { projectId: ctx.projectId },
          body: {
            title: "Browse catalog without requirement",
            criteria: [{ text: "Catalog loads" }],
          } as never,
        },
        as,
      )
    ).data;
    await repos.useCases.create({
      projectId: ctx.projectId,
      number: 99,
      title: "Deprecated use case",
      status: "deprecated",
    });

    // Coverage on project A must stay clean and report only the unlinked live use case.
    violations.clear();
    const coverageA = (
      await coverageApi.getRequirementCoverage.fetch(
        { params: { projectId: ctx.projectId }, query: {} },
        as,
      )
    ).data;
    violations.expectNone();
    expect(coverageA.gaps.useCasesWithoutRequirement).toEqual([
      {
        number: unlinkedUc.number,
        title: "Browse catalog without requirement",
      },
    ]);

    // Coverage on project B (which itself holds 1,100 linked criteria) also stays clean.
    violations.clear();
    const coverageB = (
      await coverageApi.getRequirementCoverage.fetch(
        { params: { projectId: projectB }, query: {} },
        as,
      )
    ).data;
    violations.expectNone();
    expect(coverageB.gaps.useCasesWithoutRequirement).toEqual([]);
  });
});
