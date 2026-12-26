import { ProjectSecurityService, ResourceLinkService } from "@lore/core/api";
import { epics, quests, releases } from "@lore/plan/schemas";
import { appInstances } from "@lore/ship/schemas";
import { $inject, Alepha } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $repository } from "alepha/orm";
import { NotFoundError } from "alepha/server";

import { type Persona, personas } from "../entities/personas.ts";
import { useCaseActors } from "../entities/useCaseActors.ts";
import { type UseCaseRun, useCaseRuns } from "../entities/useCaseRuns.ts";
import { type UseCase, useCases } from "../entities/useCases.ts";
import {
  orderReleases,
  releaseOfRun,
  retainedReleaseIds,
  type RunReleaseRow,
} from "../runReleases.ts";
import type {
  InsightRelease,
  PersonaAppCopies,
  PersonaAppCopy,
  PersonaChange,
  PersonaChanges,
  PersonaShowcase,
  ShowcaseItem,
} from "../schemas/personaInsightSchemas.ts";
import { PersonaTicketService } from "./PersonaTicketService.ts";
import { RequirementsBuckets } from "./RequirementsBuckets.ts";
import { UseCaseService } from "./UseCaseService.ts";

/**
 * What a persona's page reads beyond the row (#E153): its scope changes
 * since its last run, where "Open as" leads, its showcase of recordings,
 * and the retention rule that keeps the evidence bucket from growing with
 * every release. All computed on read; nothing here is stored.
 */
export class PersonaInsightService {
  protected readonly alepha = $inject(Alepha);
  protected readonly personas = $repository(personas);
  protected readonly actors = $repository(useCaseActors);
  protected readonly useCases = $repository(useCases);
  protected readonly runs = $repository(useCaseRuns);
  protected readonly quests = $repository(quests);
  protected readonly epics = $repository(epics);
  protected readonly releases = $repository(releases);
  protected readonly copies = $repository(appInstances);
  protected readonly links = $inject(ResourceLinkService);
  protected readonly security = $inject(ProjectSecurityService);
  protected readonly useCaseService = $inject(UseCaseService);
  protected readonly buckets = $inject(RequirementsBuckets);
  protected readonly dt = $inject(DateTimeProvider);

  protected isRecording(mimeType: string): boolean {
    return mimeType.startsWith("video/");
  }

  /**
   * A live persona of the project by its number, or a 404.
   */
  public async personaByNumber(
    projectId: number,
    number: number,
  ): Promise<Persona> {
    const [persona] = await this.personas.findMany({
      where: { projectId: { eq: projectId }, number: { eq: number } },
      limit: 1,
    });
    if (!persona) {
      throw new NotFoundError(`Persona #A${number} not found`);
    }
    return persona;
  }

  /**
   * The live use cases the persona acts in.
   */
  public async useCasesOf(persona: Persona): Promise<UseCase[]> {
    const rows = await this.actors.findMany({
      where: { personaId: { eq: persona.id } },
      columns: ["useCaseId"],
    });
    const ids = [...new Set(rows.map((it) => it.useCaseId))];
    if (ids.length === 0) return [];
    const found = await this.useCases.findMany({
      where: { id: { inArray: ids } },
    });
    return found.sort((a, b) => a.number - b.number);
  }

  protected async orderedReleases(projectId: number) {
    return orderReleases(
      await this.releases.findMany({
        where: { projectId: { eq: projectId } },
        columns: [
          "id",
          "number",
          "tag",
          "title",
          "releasedAt",
          "defaultSince",
          "draftAt",
        ],
      }),
    );
  }

  protected toRelease(
    row: RunReleaseRow | undefined,
  ): InsightRelease | undefined {
    return row
      ? {
          id: row.id,
          tag: row.tag,
          title: row.title,
          releasedAt: row.releasedAt,
        }
      : undefined;
  }

  /**
   * Batch form of `changesOf(persona).changes.length > 0` for the dashboard's
   * `personaHealth` tile (#Q5354): identifies which personas have completed
   * quests (via covering epics or direct mentions) newer than their latest
   * run, in fixed set reads instead of calling {@link changesOf} per persona.
   */
  public async changedPersonaIds(
    projectId: number,
    list: Persona[],
    preloadedCases?: Array<{
      id: number;
      lastRunAt?: string;
      actorPersonaIds: number[];
      coveringEpicIds: number[];
    }>,
  ): Promise<Set<number>> {
    const changed = new Set<number>();
    if (list.length === 0) return changed;
    const personaIds = list.map((it) => it.id);

    const casesByPersona = new Map<number, number[]>();
    const maxRunByCase = new Map<number, string>();
    const epicsByCase = new Map<number, number[]>();
    let mentions: Array<{ fromId: string; toId: string }>;

    if (preloadedCases) {
      for (const c of preloadedCases) {
        if (c.lastRunAt) maxRunByCase.set(c.id, c.lastRunAt);
        if (c.coveringEpicIds.length) epicsByCase.set(c.id, c.coveringEpicIds);
        for (const personaId of c.actorPersonaIds) {
          const listOfCases = casesByPersona.get(personaId) ?? [];
          listOfCases.push(c.id);
          casesByPersona.set(personaId, listOfCases);
        }
      }
      mentions = await this.links.mentionsTo(
        "persona",
        personaIds.map(String),
        "quest",
      );
    } else {
      const actorRows = await this.actors.findMany({
        where: { personaId: { inArray: personaIds } },
        columns: ["personaId", "useCaseId"],
      });
      const allCaseIds = [...new Set(actorRows.map((it) => it.useCaseId))];
      if (allCaseIds.length === 0) return changed;
      const liveCases = await this.useCases.findMany({
        where: { id: { inArray: allCaseIds } },
        columns: ["id"],
      });
      const liveCaseIds = liveCases.map((it) => it.id);
      if (liveCaseIds.length === 0) return changed;
      const liveCaseSet = new Set(liveCaseIds);

      const [runMaxRows, covers, mentionRows] = await Promise.all([
        this.runs.aggregate({
          select: { useCaseId: true, ranAt: { max: true } },
          where: { useCaseId: { inArray: liveCaseIds } },
          groupBy: ["useCaseId"],
        }),
        this.links.relationsTo("covers", "usecase", liveCaseIds.map(String)),
        this.links.mentionsTo("persona", personaIds.map(String), "quest"),
      ]);
      mentions = mentionRows;

      for (const row of runMaxRows) {
        if (row.ranAt.max) {
          maxRunByCase.set(
            row.useCaseId,
            this.dt.of(row.ranAt.max).toISOString(),
          );
        }
      }
      for (const row of actorRows) {
        if (!liveCaseSet.has(row.useCaseId)) continue;
        const listOfCases = casesByPersona.get(row.personaId) ?? [];
        listOfCases.push(row.useCaseId);
        casesByPersona.set(row.personaId, listOfCases);
      }
      for (const row of covers) {
        const caseId = Number(row.toId);
        const epicId = Number(row.fromId);
        const listOfEpics = epicsByCase.get(caseId) ?? [];
        listOfEpics.push(epicId);
        epicsByCase.set(caseId, listOfEpics);
      }
    }

    const lastRunByPersona = new Map<number, string>();
    let minLastRunAt: string | undefined;
    for (const personaId of personaIds) {
      let latest: string | undefined;
      for (const caseId of casesByPersona.get(personaId) ?? []) {
        const ranAt = maxRunByCase.get(caseId);
        if (ranAt && (!latest || ranAt > latest)) latest = ranAt;
      }
      if (latest) {
        lastRunByPersona.set(personaId, latest);
        if (!minLastRunAt || latest < minLastRunAt) minLastRunAt = latest;
      }
    }
    if (!minLastRunAt) return changed;

    const epicIds = new Set<number>();
    for (const personaId of lastRunByPersona.keys()) {
      for (const caseId of casesByPersona.get(personaId) ?? []) {
        for (const epicId of epicsByCase.get(caseId) ?? []) {
          epicIds.add(epicId);
        }
      }
    }

    const mentionsByPersona = new Map<number, number[]>();
    const mentionQuestIds = new Set<number>();
    for (const row of mentions) {
      const personaId = Number(row.toId);
      if (!lastRunByPersona.has(personaId)) continue;
      const questId = Number(row.fromId);
      const listOfQuests = mentionsByPersona.get(personaId) ?? [];
      listOfQuests.push(questId);
      mentionsByPersona.set(personaId, listOfQuests);
      mentionQuestIds.add(questId);
    }

    const [viaEpic, viaMention] = await Promise.all([
      epicIds.size
        ? this.quests.findMany({
            where: {
              projectId: { eq: projectId },
              epicId: { inArray: [...epicIds] },
              completedAt: { gt: minLastRunAt },
            },
            columns: ["epicId", "completedAt"],
          })
        : [],
      mentionQuestIds.size
        ? this.quests.findMany({
            where: {
              projectId: { eq: projectId },
              id: { inArray: [...mentionQuestIds] },
              completedAt: { gt: minLastRunAt },
            },
            columns: ["id", "completedAt"],
          })
        : [],
    ]);

    const latestByEpic = new Map<number, string>();
    for (const quest of viaEpic) {
      if (!quest.epicId || !quest.completedAt) continue;
      const prev = latestByEpic.get(quest.epicId);
      if (!prev || quest.completedAt > prev) {
        latestByEpic.set(quest.epicId, quest.completedAt);
      }
    }
    const completedByQuest = new Map<number, string>();
    for (const quest of viaMention) {
      if (quest.completedAt) completedByQuest.set(quest.id, quest.completedAt);
    }

    for (const [personaId, lastRunAt] of lastRunByPersona) {
      let hasChange = false;
      for (const caseId of casesByPersona.get(personaId) ?? []) {
        for (const epicId of epicsByCase.get(caseId) ?? []) {
          const at = latestByEpic.get(epicId);
          if (at && at > lastRunAt) {
            hasChange = true;
            break;
          }
        }
        if (hasChange) break;
      }
      if (!hasChange) {
        for (const questId of mentionsByPersona.get(personaId) ?? []) {
          const at = completedByQuest.get(questId);
          if (at && at > lastRunAt) {
            hasChange = true;
            break;
          }
        }
      }
      if (hasChange) changed.add(personaId);
    }
    return changed;
  }

  /**
   * The quests that touch a persona, completed: through an epic covering one
   * of its use cases, or a mention of it. Then those completed since its last
   * run, and every one of them grouped by release, newest first.
   */
  public async changesOf(persona: Persona): Promise<PersonaChanges> {
    const cases = await this.useCasesOf(persona);
    const caseIds = cases.map((it) => it.id);
    const [covers, mentions, lastRun, ordered] = await Promise.all([
      this.links.relationsTo("covers", "usecase", caseIds.map(String)),
      this.links.mentionsTo("persona", [String(persona.id)], "quest"),
      caseIds.length
        ? this.runs.findMany({
            where: { useCaseId: { inArray: caseIds } },
            orderBy: [{ column: "ranAt", direction: "desc" }],
            columns: ["ranAt"],
            limit: 1,
          })
        : [],
      this.orderedReleases(persona.projectId),
    ]);
    const epicIds = [...new Set(covers.map((it) => Number(it.fromId)))];
    const mentionIds = [...new Set(mentions.map((it) => Number(it.fromId)))];
    const [viaEpic, viaMention, epicRows] = await Promise.all([
      epicIds.length
        ? this.quests.findMany({
            where: {
              projectId: { eq: persona.projectId },
              epicId: { inArray: epicIds },
              completedAt: { isNotNull: true },
            },
          })
        : [],
      mentionIds.length
        ? this.quests.findMany({
            where: {
              projectId: { eq: persona.projectId },
              id: { inArray: mentionIds },
              completedAt: { isNotNull: true },
            },
          })
        : [],
      epicIds.length
        ? this.epics.findMany({
            where: { id: { inArray: epicIds } },
            columns: ["id", "number", "releaseId"],
          })
        : [],
    ]);
    const epicOf = new Map(epicRows.map((it) => [it.id, it]));
    const releaseOf = new Map(ordered.map((it) => [it.id, it]));

    const found = new Map<number, PersonaChange>();
    for (const [via, rows] of [
      ["epic", viaEpic],
      ["mention", viaMention],
    ] as const) {
      for (const quest of rows) {
        if (found.has(quest.id) || !quest.completedAt) continue;
        const epic = quest.epicId ? epicOf.get(quest.epicId) : undefined;
        const releaseId = quest.releaseId ?? epic?.releaseId;
        found.set(quest.id, {
          questNumber: quest.shortId,
          title: quest.title,
          completedAt: quest.completedAt,
          via,
          epicNumber: epic?.number,
          release: this.toRelease(
            releaseId ? releaseOf.get(releaseId) : undefined,
          ),
        });
      }
    }
    const all = [...found.values()].sort((a, b) =>
      b.completedAt.localeCompare(a.completedAt),
    );
    const lastRunAt = lastRun[0]?.ranAt;
    const changes = lastRunAt
      ? all.filter((it) => it.completedAt > lastRunAt)
      : [];

    let toReverify = 0;
    if (changes.length) {
      if (changes.some((it) => it.via === "mention")) {
        toReverify = cases.length;
      } else {
        const resources = await this.useCaseService.toResources(cases);
        toReverify = resources.filter((it) => it.stale).length;
      }
    }

    // What's new per release, newest first; the unreleased group first.
    const rank = new Map(ordered.map((it, index) => [it.id, index]));
    const groups = new Map<number, PersonaChange[]>();
    for (const change of all) {
      const key = change.release?.id ?? -1;
      groups.set(key, [...(groups.get(key) ?? []), change]);
    }
    const releasesOut = [...groups]
      .sort(
        ([a], [b]) =>
          (b === -1 ? Infinity : (rank.get(b) ?? 0)) -
          (a === -1 ? Infinity : (rank.get(a) ?? 0)),
      )
      .map(([key, list]) => ({
        release: key === -1 ? undefined : list[0].release,
        quests: list,
      }));

    return {
      lastRunAt,
      useCases: cases.length,
      toReverify,
      changes,
      releases: releasesOut,
    };
  }

  /**
   * Where "Open as" leads: the persona's app copy, looked up by its app and
   * env names. Never a production copy, and nothing without Ship.
   */
  public async appCopyOf(persona: Persona): Promise<PersonaAppCopy> {
    const app = persona.environmentApp;
    const env = persona.environmentEnv;
    if (!app || !env) return { state: "none", app, env };
    const capabilities = await this.security.capabilitiesOf(persona.projectId);
    if (!capabilities.ship) return { state: "ship_off", app, env };
    return this.resolveAppCopy(persona.projectId, app, env);
  }

  /**
   * Batched "Open as" lookup for every persona of a project (#Q5605): checks
   * Ship once and deduplicates `(app, env)` readiness checks across personas
   * instead of running one request per card.
   */
  public async appCopiesOfProject(
    projectId: number,
  ): Promise<PersonaAppCopies> {
    const rows = await this.personas.findMany({
      where: { projectId: { eq: projectId } },
    });
    if (rows.length === 0) return {};

    const result: PersonaAppCopies = {};
    const withPair: Array<{ number: number; app: string; env: string }> = [];
    for (const persona of rows) {
      const app = persona.environmentApp;
      const env = persona.environmentEnv;
      if (!app || !env) {
        result[String(persona.number)] = { state: "none", app, env };
        continue;
      }
      withPair.push({ number: persona.number, app, env });
    }
    if (withPair.length === 0) return result;

    const capabilities = await this.security.capabilitiesOf(projectId);
    if (!capabilities.ship) {
      for (const item of withPair) {
        result[String(item.number)] = {
          state: "ship_off",
          app: item.app,
          env: item.env,
        };
      }
      return result;
    }

    const byPair = new Map<string, PersonaAppCopy>();
    for (const item of withPair) {
      const key = `${item.app}\0${item.env}`;
      let copy = byPair.get(key);
      if (!copy) {
        copy = await this.resolveAppCopy(projectId, item.app, item.env);
        byPair.set(key, copy);
      }
      result[String(item.number)] = copy;
    }
    return result;
  }

  protected async resolveAppCopy(
    projectId: number,
    app: string,
    env: string,
  ): Promise<PersonaAppCopy> {
    // Signing in is the rule now (#Q4599): a copy whose persona mode is on,
    // shipped and, on production, confirmed, is opened signed in, through a
    // ticket minted on the click.
    const ready = await this.alepha
      .inject(PersonaTicketService)
      .readiness(projectId, app, env);
    if (ready.ready) {
      return { state: "ready", app, env, url: ready.copy.url, signIn: true };
    }
    // Production without a confirmed mode stays closed, as it always was.
    if (env === "production") {
      return { state: "production", app, env, reason: ready.message };
    }
    const [copy] = await this.copies.findMany({
      where: {
        projectId: { eq: projectId },
        app: { eq: app },
        env: { eq: env },
      },
      columns: ["id", "url"],
      limit: 1,
    });
    if (!copy?.url) return { state: "missing", app, env };
    return {
      state: "ready",
      app,
      env,
      url: copy.url,
      signIn: false,
      reason: ready.message,
    };
  }

  /**
   * The persona's showcase: per release, newest first, the latest run of
   * each of its use cases that holds a recording.
   */
  public async showcaseOf(persona: Persona): Promise<PersonaShowcase> {
    const cases = await this.useCasesOf(persona);
    if (cases.length === 0) return [];
    const [runs, ordered, resources] = await Promise.all([
      this.runs.findMany({
        where: { useCaseId: { inArray: cases.map((it) => it.id) } },
        orderBy: [{ column: "ranAt", direction: "desc" }],
      }),
      this.orderedReleases(persona.projectId),
      this.useCaseService.toResources(cases),
    ]);
    const byCase = new Map(resources.map((it) => [it.id, it]));
    const rank = new Map(ordered.map((it, index) => [it.id, index]));
    const groups = new Map<
      number,
      { release?: InsightRelease; items: Map<number, ShowcaseItem> }
    >();
    for (const run of runs) {
      const recording = run.evidence.find((it) =>
        this.isRecording(it.mimeType),
      );
      if (!recording) continue;
      const release = releaseOfRun(ordered, run.ranAt);
      const key = release?.id ?? -1;
      const group = groups.get(key) ?? {
        release: this.toRelease(release),
        items: new Map(),
      };
      groups.set(key, group);
      // Runs come newest first: the first one seen is the latest.
      if (group.items.has(run.useCaseId)) continue;
      const useCase = byCase.get(run.useCaseId);
      if (!useCase) continue;
      group.items.set(run.useCaseId, {
        useCase: { number: useCase.number, title: useCase.title },
        runId: run.id,
        ranAt: run.ranAt,
        stale:
          run.scenarioVersion < useCase.scenarioVersion ||
          (useCase.lastRun?.id === run.id && useCase.stale),
        removed: !!recording.removedAt,
        file: recording.removedAt
          ? undefined
          : {
              fileId: recording.fileId,
              name: recording.name,
              mimeType: recording.mimeType,
            },
        chapters: useCase.steps.map((it) => ({
          position: it.position,
          text: it.text,
        })),
      });
    }
    return [...groups]
      .sort(
        ([a], [b]) =>
          (b === -1 ? Infinity : (rank.get(b) ?? 0)) -
          (a === -1 ? Infinity : (rank.get(a) ?? 0)),
      )
      .map(([, group]) => ({
        release: group.release,
        items: [...group.items.values()].sort(
          (a, b) => a.useCase.number - b.useCase.number,
        ),
      }));
  }

  /**
   * Evidence retention (owner, answer 76): files are kept for the current
   * release and the three before it, and within a release only for the
   * latest run of each use case. Every other file is deleted; the run stays,
   * with its results, and its evidence entry is stamped `removedAt`.
   * Returns how many files went.
   */
  public async pruneEvidence(projectId?: number): Promise<number> {
    const runs = await this.runs.findMany({
      where: {
        evidence: { like: '%"fileId"%' },
        ...(projectId ? { projectId: { eq: projectId } } : {}),
      },
      orderBy: [{ column: "ranAt", direction: "desc" }],
    });
    const byProject = new Map<number, UseCaseRun[]>();
    for (const run of runs) {
      byProject.set(run.projectId, [
        ...(byProject.get(run.projectId) ?? []),
        run,
      ]);
    }
    let removed = 0;
    const now = this.dt.nowISOString();
    for (const [project, list] of byProject) {
      const ordered = await this.orderedReleases(project);
      const kept = retainedReleaseIds(ordered);
      const latest = new Set<string>();
      for (const run of list) {
        const live = run.evidence.filter((it) => !it.removedAt);
        if (live.length === 0) continue;
        const release = releaseOfRun(ordered, run.ranAt);
        const key = `${release?.id ?? -1}:${run.useCaseId}`;
        const inWindow = !release || kept.has(release.id);
        const isLatest = !latest.has(key);
        latest.add(key);
        if (inWindow && isLatest) continue;
        const ids = live.map((it) => it.fileId);
        await this.buckets.evidence.deleteMany(ids);
        await this.runs.updateById(run.id, {
          evidence: run.evidence.map((it) =>
            it.removedAt ? it : { ...it, removedAt: now },
          ),
        });
        removed += ids.length;
      }
    }
    return removed;
  }

  /**
   * Newest first: rows read in batches come back newest first per batch
   * only.
   */
  protected byRanAtDesc<T extends { ranAt: string }>(rows: T[]): T[] {
    return rows.sort((a, b) => b.ranAt.localeCompare(a.ranAt));
  }
}
