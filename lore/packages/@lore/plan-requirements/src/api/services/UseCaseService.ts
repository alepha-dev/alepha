import {
  BestEffort,
  collectKeysetPages,
  ResourceLinkService,
  ResourceRegistry,
} from "@lore/core/api";
import { EpicProgressService } from "@lore/plan/api";
import { $inject } from "alepha";
import { $repository, DatabaseProvider } from "alepha/orm";
import { BadRequestError } from "alepha/server";

import { personas } from "../entities/personas.ts";
import { requirements } from "../entities/requirements.ts";
import { useCaseActors } from "../entities/useCaseActors.ts";
import { useCaseAlternatives } from "../entities/useCaseAlternatives.ts";
import { useCaseCriteria } from "../entities/useCaseCriteria.ts";
import { type UseCase, useCases } from "../entities/useCases.ts";
import { useCaseSteps } from "../entities/useCaseSteps.ts";
import type { UseCaseInput } from "../schemas/useCaseInputSchema.ts";
import type { UseCaseResource } from "../schemas/useCaseResourceSchema.ts";
import { RunService } from "./RunService.ts";

/**
 * The scenario of a use case (#E153): its actors, steps, alternatives and
 * criteria, written atomically inside a transaction (#Q5473).
 *
 * - The package's own tables are written atomically first; the `actor` mirror
 *   rows follow after commit through `BestEffort`, rewritten on every save so
 *   a lost one heals without violating Postgres `25P02`.
 * - A criterion keeps its key; a new one takes `criterionSeq + 1`, so a key
 *   is never reused.
 * - Any change to a step or a criterion bumps `scenarioVersion`, and moves a
 *   validated use case back to ready.
 */
export class UseCaseService {
  protected readonly database = $inject(DatabaseProvider);
  protected readonly useCases = $repository(useCases);
  protected readonly steps = $repository(useCaseSteps);
  protected readonly alternatives = $repository(useCaseAlternatives);
  protected readonly criteria = $repository(useCaseCriteria);
  protected readonly actors = $repository(useCaseActors);
  protected readonly personas = $repository(personas);
  protected readonly requirements = $repository(requirements);
  protected readonly links = $inject(ResourceLinkService);
  protected readonly resources = $inject(ResourceRegistry);
  protected readonly bestEffort = $inject(BestEffort);
  protected readonly epicProgress = $inject(EpicProgressService);
  protected readonly runService = $inject(RunService);

  /**
   * Write the lists `input` carries onto `useCase`, then its mirrors.
   * Answers the row as it stands after the write.
   */
  public async writeScenario(
    useCase: UseCase,
    input: UseCaseInput,
    options: { created?: boolean } = {},
  ): Promise<UseCase> {
    if (input.actors) {
      await this.assertPersonas(
        useCase.projectId,
        input.actors.map((it) => it.personaId),
      );
    }

    const row = await this.database.transactional(async () => {
      let changed = false;
      let seq = useCase.criterionSeq;

      if (input.actors) {
        if (!options.created) {
          await this.actors.deleteMany({ useCaseId: { eq: useCase.id } });
        }
        const unique = new Map(input.actors.map((it) => [it.personaId, it]));
        if (unique.size) {
          await this.actors.createMany(
            [...unique.values()].map((it) => ({
              useCaseId: useCase.id,
              personaId: it.personaId,
              role: it.role ?? "primary",
            })),
          );
        }
      }

      if (input.steps) {
        const before = options.created ? [] : await this.stepsOf(useCase.id);
        const next = input.steps.map((it, index) => ({
          position: index + 1,
          actorPersonaId: it.actorPersonaId,
          text: it.text,
        }));
        if (
          JSON.stringify(this.comparableSteps(before)) !== JSON.stringify(next)
        ) {
          changed = true;
          if (!options.created) {
            await this.steps.deleteMany({ useCaseId: { eq: useCase.id } });
          }
          if (next.length) {
            await this.steps.createMany(
              next.map((it) => ({ ...it, useCaseId: useCase.id })),
            );
          }
        }
      }

      if (input.alternatives) {
        if (!options.created) {
          await this.alternatives.deleteMany({ useCaseId: { eq: useCase.id } });
        }
        if (input.alternatives.length) {
          await this.alternatives.createMany(
            input.alternatives.map((it, index) => ({
              useCaseId: useCase.id,
              key: it.key,
              text: it.text,
              position: index + 1,
            })),
          );
        }
      }

      if (input.criteria) {
        const before = options.created ? [] : await this.criteriaOf(useCase.id);
        const known = new Map(before.map((it) => [it.key, it]));
        const next = input.criteria.map((it, index) => {
          // Only a key this use case holds is kept: a freed one (a deleted
          // criterion) or one never handed out takes the next number.
          const key = it.key && known.has(it.key) ? it.key : `C${++seq}`;
          return {
            key,
            position: index + 1,
            givenText: it.givenText,
            whenText: it.whenText,
            thenText: it.thenText,
            text: it.text,
            method: it.method ?? "manual",
            alternativeKey: it.alternativeKey,
            requirementId: known.get(key)?.requirementId,
          };
        });
        if (
          JSON.stringify(this.comparableCriteria(before)) !==
          JSON.stringify(this.comparableCriteria(next))
        ) {
          changed = true;
          if (!options.created) {
            await this.criteria.deleteMany({ useCaseId: { eq: useCase.id } });
          }
          if (next.length) {
            await this.criteria.createMany(
              next.map((it) => ({ ...it, useCaseId: useCase.id })),
            );
          }
        }
      }

      let updated = useCase;
      if (seq !== useCase.criterionSeq || (changed && !options.created)) {
        updated = await this.useCases.updateById(useCase.id, {
          criterionSeq: seq,
          ...(changed && !options.created
            ? {
                scenarioVersion: useCase.scenarioVersion + 1,
                ...(useCase.status === "validated"
                  ? { status: "ready" as const }
                  : {}),
              }
            : {}),
        });
      }

      await this.database.afterCommit(() =>
        this.bestEffort.run("use case: actor mirror", () =>
          this.mirrorActors(updated.id),
        ),
      );
      return updated;
    });

    return row;
  }

  /**
   * The `actor` link rows of one use case, from `use_case_actors`.
   */
  public async mirrorActors(useCaseId: number): Promise<void> {
    const rows = await this.actors.findMany({
      where: { useCaseId: { eq: useCaseId } },
      columns: ["personaId"],
    });
    await this.links.mirrorInbound(
      "actor",
      { kind: "usecase", id: useCaseId },
      "persona",
      rows.map((it) => it.personaId),
    );
  }

  /**
   * The epics covering each use case: `covers` rows of the link graph.
   */
  public async coveringEpics(
    projectId: number,
    useCaseIds: number[],
    preloadedCovers?: Array<{ fromId: string; toId: string }>,
  ): Promise<Map<number, UseCaseResource["coveredBy"]>> {
    const byUseCase = new Map<number, UseCaseResource["coveredBy"]>();
    if (useCaseIds.length === 0) return byUseCase;
    const rows =
      preloadedCovers ??
      (await this.links.relationsTo(
        "covers",
        "usecase",
        useCaseIds.map(String),
      ));
    const epicIds = [...new Set(rows.map((it) => it.fromId))];
    const [described, progress] = await Promise.all([
      this.resources.describe("epic", projectId, epicIds),
      this.epicProgress.computeProgressOfProject(projectId),
    ]);
    const epics = new Map(described.map((it) => [it.id, it]));
    for (const row of rows) {
      const epic = epics.get(row.fromId);
      if (!epic) continue;
      const list = byUseCase.get(Number(row.toId)) ?? [];
      list.push({
        id: Number(epic.id),
        number: epic.shortId,
        title: epic.title,
        status: epic.status,
        progress: {
          completed: progress.get(Number(epic.id))?.completed ?? 0,
          total: progress.get(Number(epic.id))?.total ?? 0,
        },
      });
      byUseCase.set(Number(row.toId), list);
    }
    return byUseCase;
  }

  /**
   * Lightweight health summary for dashboard tiles (`useCaseHealth`,
   * `personaHealth`, #Q5354): skips `steps`, `alternatives`, `criteria`,
   * `epicProgress`, `personas` and `requirements`, reading only covers,
   * latest runs, development status and actors in set queries.
   */
  public async toHealthSummaries(rows: UseCase[]): Promise<
    Array<{
      id: number;
      number: number;
      title: string;
      status: UseCase["status"];
      state: UseCaseResource["state"];
      stale: boolean;
      lastRunAt?: string;
      actorPersonaIds: number[];
      coveringEpicIds: number[];
    }>
  > {
    if (rows.length === 0) return [];
    const ids = rows.map((it) => it.id);
    const covers = await this.links.relationsTo(
      "covers",
      "usecase",
      ids.map(String),
    );
    const [latest, development, actors] = await Promise.all([
      this.runService.latestOf(ids),
      this.runService.developmentOf(ids, covers),
      collectKeysetPages((limit, afterId) =>
        this.actors.findMany({
          where: {
            useCaseId: { inArray: ids },
            ...(afterId === undefined ? {} : { id: { gt: afterId } }),
          },
          columns: ["id", "useCaseId", "personaId"],
          orderBy: [{ column: "id", direction: "asc" }],
          limit,
        }),
      ),
    ]);
    const actorsByCase = new Map<number, number[]>();
    for (const row of actors) {
      const list = actorsByCase.get(row.useCaseId) ?? [];
      list.push(row.personaId);
      actorsByCase.set(row.useCaseId, list);
    }
    const epicsByCase = new Map<number, number[]>();
    for (const row of covers) {
      const caseId = Number(row.toId);
      const list = epicsByCase.get(caseId) ?? [];
      list.push(Number(row.fromId));
      epicsByCase.set(caseId, list);
    }
    return rows.map((row) => {
      const last = latest.get(row.id);
      const { state, stale } = this.runService.stateOf(
        row,
        last,
        development.get(row.id),
      );
      return {
        id: row.id,
        number: row.number,
        title: row.title,
        status: row.status,
        state,
        stale,
        lastRunAt: last?.run.ranAt,
        actorPersonaIds: actorsByCase.get(row.id) ?? [],
        coveringEpicIds: epicsByCase.get(row.id) ?? [],
      };
    });
  }

  /**
   * Every use case of `rows` as a resource, in four reads whatever their
   * number.
   */
  public async toResources(rows: UseCase[]): Promise<UseCaseResource[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((it) => it.id);
    const covers = await this.links.relationsTo(
      "covers",
      "usecase",
      ids.map(String),
    );
    const [latest, development] = await Promise.all([
      this.runService.latestOf(ids),
      this.runService.developmentOf(ids, covers),
    ]);
    // Keyset-paged (#Q5441) so 1-to-many child tables past 1,000 rows stay
    // within `db.unbounded-read`, then sorted by `position` in memory.
    const [actors, steps, alternatives, criteria, covered] = await Promise.all([
      collectKeysetPages((limit, afterId) =>
        this.actors.findMany({
          where: {
            useCaseId: { inArray: ids },
            ...(afterId === undefined ? {} : { id: { gt: afterId } }),
          },
          orderBy: [{ column: "id", direction: "asc" }],
          limit,
        }),
      ),
      collectKeysetPages((limit, afterId) =>
        this.steps.findMany({
          where: {
            useCaseId: { inArray: ids },
            ...(afterId === undefined ? {} : { id: { gt: afterId } }),
          },
          orderBy: [{ column: "id", direction: "asc" }],
          limit,
        }),
      ),
      collectKeysetPages((limit, afterId) =>
        this.alternatives.findMany({
          where: {
            useCaseId: { inArray: ids },
            ...(afterId === undefined ? {} : { id: { gt: afterId } }),
          },
          orderBy: [{ column: "id", direction: "asc" }],
          limit,
        }),
      ),
      collectKeysetPages((limit, afterId) =>
        this.criteria.findMany({
          where: {
            useCaseId: { inArray: ids },
            ...(afterId === undefined ? {} : { id: { gt: afterId } }),
          },
          orderBy: [{ column: "id", direction: "asc" }],
          limit,
        }),
      ),
      this.coveringEpics(rows[0].projectId, ids, covers),
    ]);
    steps.sort((a, b) => a.position - b.position);
    alternatives.sort((a, b) => a.position - b.position);
    criteria.sort((a, b) => a.position - b.position);
    const personaIds = [...new Set(actors.map((it) => it.personaId))];
    const people = personaIds.length
      ? await this.personas.findMany(
          {
            where: { id: { inArray: personaIds } },
            columns: ["id", "number", "name", "alephaRole"],
          },
          { force: true },
        )
      : [];
    const person = new Map(people.map((it) => [it.id, it]));
    const requirementIds = [
      ...new Set(
        criteria.flatMap((it) => (it.requirementId ? [it.requirementId] : [])),
      ),
    ];
    const verified = requirementIds.length
      ? await this.requirements.findMany({
          where: { id: { inArray: requirementIds } },
          columns: ["id", "number"],
        })
      : [];
    const numberOf = new Map(verified.map((it) => [it.id, it.number]));
    return rows.map((row) => {
      const { deletedAt: _deleted, ...rest } = row;
      const last = latest.get(row.id);
      const { state, stale } = this.runService.stateOf(
        row,
        last,
        development.get(row.id),
      );
      return {
        ...rest,
        state,
        stale,
        lastRun: last
          ? {
              id: last.run.id,
              ranAt: last.run.ranAt,
              by: last.run.by,
              client: last.run.client,
              app: last.run.app,
              env: last.run.env,
              results: last.results.map((it) => ({
                key: it.criterionKey,
                result: it.result,
                note: it.note,
              })),
            }
          : undefined,
        actors: actors
          .filter((it) => it.useCaseId === row.id)
          .flatMap((it) => {
            const p = person.get(it.personaId);
            return p
              ? [
                  {
                    personaId: it.personaId,
                    role: it.role,
                    number: p.number,
                    name: p.name,
                    ...(p.alephaRole ? { alephaRole: p.alephaRole } : {}),
                  },
                ]
              : [];
          }),
        steps: steps
          .filter((it) => it.useCaseId === row.id)
          .map((it) => ({
            id: it.id,
            position: it.position,
            actorPersonaId: it.actorPersonaId,
            text: it.text,
          })),
        alternatives: alternatives
          .filter((it) => it.useCaseId === row.id)
          .map((it) => ({ id: it.id, key: it.key, text: it.text })),
        criteria: criteria
          .filter((it) => it.useCaseId === row.id)
          .map(({ useCaseId: _useCase, ...it }) => ({
            ...it,
            requirementNumber: it.requirementId
              ? numberOf.get(it.requirementId)
              : undefined,
          })),
        coveredBy: covered.get(row.id) ?? [],
      };
    });
  }

  protected async stepsOf(useCaseId: number) {
    return await this.steps.findMany({
      where: { useCaseId: { eq: useCaseId } },
      orderBy: [{ column: "position", direction: "asc" }],
    });
  }

  protected async criteriaOf(useCaseId: number) {
    return await this.criteria.findMany({
      where: { useCaseId: { eq: useCaseId } },
      orderBy: [{ column: "position", direction: "asc" }],
    });
  }

  protected comparableSteps(
    rows: Array<{ position: number; actorPersonaId?: number; text: string }>,
  ) {
    return rows.map((it) => ({
      position: it.position,
      actorPersonaId: it.actorPersonaId,
      text: it.text,
    }));
  }

  protected comparableCriteria(
    rows: Array<{
      key: string;
      givenText?: string;
      whenText?: string;
      thenText?: string;
      text?: string;
      method: string;
      alternativeKey?: string;
    }>,
  ) {
    return rows.map((it) => [
      it.key,
      it.givenText ?? "",
      it.whenText ?? "",
      it.thenText ?? "",
      it.text ?? "",
      it.method,
      it.alternativeKey ?? "",
    ]);
  }

  /**
   * Every actor is a live persona of the project.
   */
  protected async assertPersonas(
    projectId: number,
    ids: number[],
  ): Promise<void> {
    if (ids.length === 0) return;
    const found = await this.personas.findMany({
      where: {
        projectId: { eq: projectId },
        id: { inArray: [...new Set(ids)] },
      },
      columns: ["id"],
    });
    if (found.length !== new Set(ids).size) {
      throw new BadRequestError("An actor is not a persona of this project");
    }
  }
}
