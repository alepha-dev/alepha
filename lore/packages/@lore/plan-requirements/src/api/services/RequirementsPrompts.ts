import {
  BoundParameters,
  type PromptArgContext,
  PromptRegistry,
} from "@lore/core/api";
import type { Project } from "@lore/core/schemas";
import { formatReference } from "@lore/core/web";
import { $inject } from "alepha";
import { $repository } from "alepha/orm";

import { type Persona, personas } from "../entities/personas.ts";
import { requirements } from "../entities/requirements.ts";
import { useCaseCriteria } from "../entities/useCaseCriteria.ts";
import { useCases } from "../entities/useCases.ts";
import {
  draftEpicUseCasesPromptText,
  draftUseCasesPromptText,
  exploreAsPersonaPromptText,
  importSpecificationPromptText,
  prepareUseCaseDemoPromptText,
  testPersonaPromptText,
  testStaleUseCasesPromptText,
  testUseCasePromptText,
  writeUseCaseSpecPromptText,
} from "../prompts/requirementsPrompts.ts";
import type { UseCaseResource } from "../schemas/useCaseResourceSchema.ts";
import { LocalRunEnv } from "./LocalRunEnv.ts";
import { UseCaseService } from "./UseCaseService.ts";

/**
 * Requirements' built-in prompts and the items its args name (#Q4343): its
 * tests, explore, spec, demo, import and drafts, the only way in since the
 * Verify dialog went (#Q4752), so a project can run, trigger and pin them.
 * Drafting takes a requirement or an epic, which is two built-ins, since an
 * arg has one type.
 *
 * Each needs Plan's `requirements` option, and comes pinned to the view
 * whose item fills its arg (#Q4412): the use case, persona and requirement
 * views Requirements registers, the epic view Plan does. The use case, persona and
 * requirement args read their item by its number; Remember registers the
 * folio arg, Plan the epic arg.
 */
export class RequirementsPrompts {
  protected readonly registry = $inject(PromptRegistry);
  protected readonly useCases = $repository(useCases);
  protected readonly personas = $repository(personas);
  protected readonly requirements = $repository(requirements);
  protected readonly criteria = $repository(useCaseCriteria);
  protected readonly scenario = $inject(UseCaseService);
  protected readonly bound = $inject(BoundParameters);
  protected readonly localEnv = $inject(LocalRunEnv);

  /**
   * The statuses of a use case a test plays: never a deprecated one.
   */
  public static readonly PLAYABLE: readonly string[] = [
    "draft",
    "ready",
    "validated",
  ];

  constructor() {
    const needs = { capability: "plan", option: "requirements" } as const;
    const playable = [...RequirementsPrompts.PLAYABLE];
    // The pages Requirements' prompts are pinned to (#Q4412), each shown
    // with its item filled in. The requirement view is the detail panel of
    // the requirements list, as the feedback view is of the feedback list.
    // No folio view is pinnable: `import-specification` is pinned to the
    // requirements list, whose run dialog asks the folio (#Q4752).
    for (const page of [
      { key: "requirements", label: "Requirement list" },
      { key: "use-cases", label: "Use case list" },
      { key: "use-case", label: "Use case view", gives: "useCase" },
      { key: "persona", label: "Persona view", gives: "persona" },
      { key: "requirement", label: "Requirement view", gives: "requirement" },
    ] as const) {
      this.registry.registerPage({ ...page, needs });
    }
    this.registry.register({
      name: "test-use-case",
      title: "Test a use case",
      description:
        "Play a use case in the app as its persona, fixing nothing, and record one run with a result per criterion.",
      args: [{ name: "useCase", type: "useCase", accepts: playable }],
      source: "read",
      permission: "usecase:write",
      needs,
      text: testUseCasePromptText,
      pins: ["use-case"],
      oneShot: true,
    });
    // One template, two built-ins (#Q4752, review answer 1): the stale
    // flag is fixed here, since an arg carries no option.
    for (const stale of [false, true]) {
      this.registry.register({
        name: stale ? "test-persona-stale" : "test-persona",
        title: stale
          ? "Test a persona's stale use cases"
          : "Test a persona's use cases",
        description: stale
          ? "Play each stale use case a persona acts in, fixing nothing, and record one run per use case."
          : "Play every use case a persona acts in, fixing nothing, and record one run per use case.",
        args: [{ name: "persona", type: "persona" }],
        source: "read",
        permission: "usecase:write",
        needs,
        text: testPersonaPromptText(stale),
        pins: ["persona"],
        oneShot: true,
      });
    }
    this.registry.register({
      name: "test-stale-use-cases",
      title: "Test every stale use case",
      description:
        "Play every stale use case of the project in one job, fixing nothing, and record one run per use case.",
      args: [],
      source: "read",
      permission: "usecase:write",
      needs,
      text: testStaleUseCasesPromptText,
      pins: ["use-cases"],
      fill: ({ project }) => this.staleFill(project),
      // What the use case and persona args need, for the same items.
      fillPermissions: ["usecase:read", "persona:read"],
      oneShot: true,
    });
    this.registry.register({
      name: "write-use-case-spec",
      title: "Write the end-to-end spec",
      description:
        "Write one end-to-end test per criterion of a use case into a pull request, and record the spec on it.",
      args: [{ name: "useCase", type: "useCase", accepts: playable }],
      source: "write",
      permission: "usecase:write",
      needs,
      text: writeUseCaseSpecPromptText,
      pins: ["use-case"],
      oneShot: true,
    });
    this.registry.register({
      name: "prepare-use-case-demo",
      title: "Prepare a demo",
      description:
        "Write the demo script of a use case and the data it needs, filed as a folio linked from it.",
      args: [
        { name: "useCase", type: "useCase", accepts: ["ready", "validated"] },
      ],
      source: "read",
      permission: "folio:write",
      needs,
      text: prepareUseCaseDemoPromptText,
      pins: ["use-case"],
      oneShot: true,
    });
    this.registry.register({
      name: "explore-as-persona",
      title: "Explore as a persona",
      description:
        "Use the app in a persona's shoes and comment every friction met on the persona, changing nothing.",
      args: [{ name: "persona", type: "persona" }],
      source: "read",
      permission: "persona:write",
      needs,
      text: exploreAsPersonaPromptText,
      pins: ["persona"],
      oneShot: true,
    });
    this.registry.register({
      name: "import-specification",
      title: "Import a specification",
      description:
        "Turn every requirement a specification folio states into a requirement of the project.",
      args: [{ name: "folio", type: "folio" }],
      source: "none",
      permission: "requirement:write",
      needs,
      text: importSpecificationPromptText,
      pins: ["requirements"],
      oneShot: true,
    });
    this.registry.register({
      name: "draft-use-cases",
      title: "Draft use cases",
      description:
        "Draft the use cases that would verify a requirement, left in draft for a person to validate.",
      args: [{ name: "requirement", type: "requirement" }],
      source: "none",
      permission: "usecase:write",
      needs,
      text: draftUseCasesPromptText,
      pins: ["requirement"],
      oneShot: true,
    });
    this.registry.register({
      name: "draft-epic-use-cases",
      title: "Draft an epic's use cases",
      description:
        "Draft the use cases an epic delivers, left in draft for a person to validate.",
      args: [
        {
          name: "epic",
          type: "epic",
          accepts: ["draft", "ready", "in_progress"],
        },
      ],
      source: "none",
      permission: "usecase:write",
      needs,
      text: draftEpicUseCasesPromptText,
      pins: ["epic"],
      oneShot: true,
    });

    this.registry.registerArg({
      type: "useCase",
      permission: "usecase:read",
      resolve: (context) => this.useCaseOf(context),
    });
    this.registry.registerArg({
      type: "persona",
      permission: "persona:read",
      resolve: (context) => this.personaOf(context),
    });
    this.registry.registerArg({
      type: "requirement",
      permission: "requirement:read",
      resolve: (context) => this.requirementOf(context),
    });
    this.registry.registerOptions("useCase", (projectId, accepts) =>
      this.useCaseOptions(projectId, accepts),
    );
    this.registry.registerOptions("persona", (projectId) =>
      this.personaOptions(projectId),
    );
    this.registry.registerOptions("requirement", (projectId) =>
      this.requirementOptions(projectId),
    );
  }

  /**
   * The digits of `12`, `#12`, `#U12`.
   */
  protected numberOf(value: string): number | undefined {
    const match = /^#?[A-Za-z]?(\d{1,9})$/.exec(value.trim());
    return match ? Number(match[1]) : undefined;
  }

  /**
   * Where a persona lives, as the run reads it: the copy's app and env
   * names, or a line saying none is set.
   */
  protected environmentOf(persona?: {
    environmentApp?: string;
    environmentEnv?: string;
  }): string {
    const named = [persona?.environmentApp, persona?.environmentEnv]
      .filter(Boolean)
      .join(" ");
    return named ? `app and env "${named}"` : "none named";
  }

  protected demoAccountOf(persona?: { demoAccount?: string }): string {
    return persona?.demoAccount ? `"${persona.demoAccount}"` : "not set";
  }

  protected async useCaseOf(context: PromptArgContext) {
    const number = this.numberOf(context.value);
    if (number === undefined) return undefined;
    const row = await this.useCases.findOne({
      where: { projectId: { eq: context.project.id }, number: { eq: number } },
    });
    if (!row) return undefined;
    const [useCase] = await this.scenario.toResources([row]);
    // Every actor, in the use case's order: a test plays each one's role,
    // so the local build's snapshot holds them all (#Q4751).
    const numbers = useCase.actors.map((it) => it.number);
    const found = numbers.length
      ? await this.personas.findMany({
          where: {
            projectId: { eq: context.project.id },
            number: { inArray: numbers },
          },
        })
      : [];
    const actors = numbers
      .map((n) => found.find((it) => it.number === n))
      .filter((it) => it !== undefined);
    const persona = actors[0];
    return {
      status: row.status,
      gone: !!row.deletedAt,
      fields: {
        reference: formatReference("usecase", row.number),
        title: row.title,
        url: `${context.projectUrl}/requirements/use-cases/${row.number}`,
        number: row.number,
        id: row.id,
        steps: this.stepsText(useCase) || "None written yet.",
        criteria:
          useCase.criteria
            .map(
              (c) =>
                `- ${c.key} (${c.method})${c.alternativeKey ? ` [${c.alternativeKey}]` : ""}: ${this.criterionText(c)}`,
            )
            .join("\n") || "None written yet.",
        persona: persona ? this.personaLine(persona) : "no actor set",
        demoAccount: this.demoAccountOf(persona),
        environment: this.environmentOf(persona),
        localEnv: await this.localEnv.block(context.project.id, actors),
        signIn: LocalRunEnv.signInLines(actors),
      },
    };
  }

  protected async personaOf(context: PromptArgContext) {
    const number = this.numberOf(context.value);
    if (number === undefined) return undefined;
    const persona = await this.personas.findOne({
      where: { projectId: { eq: context.project.id }, number: { eq: number } },
    });
    if (!persona) return undefined;
    const theirs = await this.useCasesOf(context.project.id, persona.id);
    const played = theirs.filter((it) =>
      RequirementsPrompts.PLAYABLE.includes(it.status),
    );
    const cast = await this.castOf(context.project.id, played, persona);
    return {
      gone: !!persona.deletedAt,
      fields: {
        reference: formatReference("persona", persona.number),
        title: persona.name,
        url: `${context.projectUrl}/requirements/personas/${persona.number}`,
        number: persona.number,
        id: persona.id,
        role: persona.role || "no role set",
        useCases:
          theirs
            .map(
              (it) => `- ${formatReference("usecase", it.number)} ${it.title}`,
            )
            .join("\n") || "None yet.",
        criteria: theirs
          .flatMap((it) =>
            it.criteria.map(
              (c) =>
                `- ${formatReference("usecase", it.number)} ${c.key} (${c.method}): ${this.criterionText(c)}`,
            ),
          )
          .join("\n"),
        demoAccount: this.demoAccountOf(persona),
        environment: this.environmentOf(persona),
        localEnv: await this.localEnv.block(context.project.id, [persona]),
        signIn: LocalRunEnv.signInLines([persona]),
        scenarios: this.scenariosText(played),
        staleScenarios: this.scenariosText(played.filter((it) => it.stale)),
        castEnv: await this.localEnv.block(context.project.id, cast),
        castSignIn: LocalRunEnv.signInLines(cast),
      },
    };
  }

  protected async requirementOf(context: PromptArgContext) {
    const number = this.numberOf(context.value);
    if (number === undefined) return undefined;
    const row = await this.requirements.findOne({
      where: { projectId: { eq: context.project.id }, number: { eq: number } },
    });
    if (!row) return undefined;
    const verifying = await this.criteria.findMany({
      where: { requirementId: { eq: row.id } },
    });
    // Batched under D1's bind limit (#Q3959).
    const cases = await this.bound.collect(
      [...new Set(verifying.map((it) => it.useCaseId))],
      (batch) =>
        this.useCases.findMany({
          where: { id: { inArray: batch } },
          columns: ["id", "number"],
        }),
    );
    return {
      gone: !!row.deletedAt,
      fields: {
        reference: formatReference("requirement", row.number),
        title: row.statement,
        url: `${context.projectUrl}/requirements?requirement=${row.number}`,
        number: row.number,
        id: row.id,
        description: row.description || row.statement,
        verifiedBy:
          verifying
            .map(
              (c) =>
                `- ${formatReference("usecase", cases.find((it) => it.id === c.useCaseId)?.number ?? 0)} ${c.key}: ${this.criterionText(c)}`,
            )
            .join("\n") || "Nothing yet.",
      },
    };
  }

  /**
   * A use case's numbered steps, each with its actor ("System" for none),
   * then its alternatives.
   */
  protected stepsText(useCase: UseCaseResource): string {
    const who = new Map(useCase.actors.map((a) => [a.personaId, a.name]));
    return [
      ...useCase.steps.map(
        (s) =>
          `${s.position}. ${s.actorPersonaId ? `${who.get(s.actorPersonaId) ?? "?"}: ` : "System: "}${s.text}`,
      ),
      ...useCase.alternatives.map((a) => `${a.key}. ${a.text}`),
    ].join("\n");
  }

  /**
   * A criterion in one line: its free text, or its Given / When / Then.
   */
  protected criterionText(c: {
    text?: string;
    givenText?: string;
    whenText?: string;
    thenText?: string;
  }): string {
    return (
      c.text ??
      [
        c.givenText && `Given ${c.givenText}`,
        c.whenText && `when ${c.whenText}`,
        c.thenText && `then ${c.thenText}`,
      ]
        .filter(Boolean)
        .join(", ")
    );
  }

  /**
   * `#A2 Léa (Shop manager)`.
   */
  protected personaLine(p: {
    number: number;
    name: string;
    role?: string;
  }): string {
    return `${formatReference("persona", p.number)} ${p.name}${p.role ? ` (${p.role})` : ""}`;
  }

  /**
   * The use cases a persona acts in.
   */
  protected async useCasesOf(
    projectId: number,
    personaId: number,
  ): Promise<UseCaseResource[]> {
    const rows = await this.useCases.findMany({
      where: { projectId: { eq: projectId } },
    });
    const all = await this.scenario.toResources(rows);
    return all.filter((it) => it.actors.some((a) => a.personaId === personaId));
  }

  /**
   * Use cases as a test of several reads them (#Q4752): each with its
   * actors, scenario and criteria, or a line saying there is none.
   */
  protected scenariosText(list: UseCaseResource[]): string {
    if (list.length === 0) return "None: there is nothing to play.";
    return list
      .map((it) =>
        [
          `### ${formatReference("usecase", it.number)} ${it.title}${it.stale ? " (stale)" : ""}`,
          "",
          `As: ${it.actors.map((a) => this.personaLine({ number: a.number, name: a.name })).join(", ") || "no actor set"}`,
          "",
          "Scenario:",
          this.stepsText(it) || "None written yet.",
          "",
          "Acceptance criteria:",
          it.criteria
            .map(
              (c) =>
                `- ${c.key} (${c.method})${c.alternativeKey ? ` [${c.alternativeKey}]` : ""}: ${this.criterionText(c)}`,
            )
            .join("\n") || "None written yet.",
        ].join("\n"),
      )
      .join("\n\n");
  }

  /**
   * Every persona a set of use cases is played as, by number, `first` (the
   * persona a test is about) included even when it plays none.
   */
  protected async castOf(
    projectId: number,
    list: UseCaseResource[],
    first?: Persona,
  ): Promise<Persona[]> {
    const numbers = new Set(
      list.flatMap((it) => it.actors.map((a) => a.number)),
    );
    if (first) numbers.delete(first.number);
    const others = numbers.size
      ? await this.personas.findMany({
          where: {
            projectId: { eq: projectId },
            number: { inArray: [...numbers] },
          },
          orderBy: [{ column: "number", direction: "asc" }],
        })
      : [];
    return [...(first ? [first] : []), ...others.filter((it) => !it.deletedAt)];
  }

  /**
   * What `test-stale-use-cases` reads from the project at each render: the
   * stale use cases it may play, and the env block of their cast.
   */
  protected async staleFill(project: Project) {
    const rows = await this.useCases.findMany({
      where: { projectId: { eq: project.id } },
      orderBy: [{ column: "number", direction: "asc" }],
    });
    const stale = (
      await this.scenario.toResources(rows.filter((it) => !it.deletedAt))
    ).filter(
      (it) => it.stale && RequirementsPrompts.PLAYABLE.includes(it.status),
    );
    const cast = await this.castOf(project.id, stale);
    return {
      staleUseCases: this.scenariosText(stale),
      staleEnv: await this.localEnv.block(project.id, cast),
      staleSignIn: LocalRunEnv.signInLines(cast),
    };
  }

  /**
   * The newest use cases an arg may take.
   */
  protected async useCaseOptions(projectId: number, accepts?: string[]) {
    const rows = await this.useCases.findMany({
      where: { projectId: { eq: projectId } },
      columns: ["number", "title", "status", "deletedAt"],
      orderBy: [{ column: "number", direction: "desc" }],
      limit: 200,
    });
    return rows
      .filter(
        (it) =>
          !it.deletedAt && (!accepts?.length || accepts.includes(it.status)),
      )
      .map((it) => ({
        value: String(it.number),
        label: `${formatReference("usecase", it.number)} ${it.title}`,
      }));
  }

  protected async personaOptions(projectId: number) {
    const rows = await this.personas.findMany({
      where: { projectId: { eq: projectId } },
      columns: ["number", "name", "deletedAt"],
      orderBy: [{ column: "number", direction: "asc" }],
      limit: 200,
    });
    return rows
      .filter((it) => !it.deletedAt)
      .map((it) => ({
        value: String(it.number),
        label: `${formatReference("persona", it.number)} ${it.name}`,
      }));
  }

  protected async requirementOptions(projectId: number) {
    const rows = await this.requirements.findMany({
      where: { projectId: { eq: projectId } },
      columns: ["number", "statement", "deletedAt"],
      orderBy: [{ column: "number", direction: "desc" }],
      limit: 200,
    });
    return rows
      .filter((it) => !it.deletedAt)
      .map((it) => ({
        value: String(it.number),
        label: `${formatReference("requirement", it.number)} ${it.statement}`,
      }));
  }
}
