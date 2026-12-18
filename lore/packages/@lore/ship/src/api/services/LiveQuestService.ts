import {
  chunkList,
  type LiveQuestInstance,
  LiveQuestRegistry,
  type ProjectLiveness,
  type RecordedQuestCommits,
} from "@lore/core/api";
import { $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $repository } from "alepha/orm";

import { appInstances } from "../entities/appInstances.ts";
import { deployments } from "../entities/deployments.ts";
import { CommitAncestryService } from "./CommitAncestryService.ts";
import {
  type CommitQuests,
  CommitQuestSetService,
} from "./CommitQuestSetService.ts";
import {
  type DeployedBuild,
  DeployedBuildService,
} from "./DeployedBuildService.ts";

/**
 * Where a quest's commits run (#E154, folio #F1516): the reads over
 * `commit_quest_sets` and the commit each deployment snapshots.
 *
 * A copy's **live set** is the set of the commit its newest succeeded
 * deployment ran, read the way `DeployedBuildService.latest` reads it. A
 * rollback by either path is therefore right with nothing recomputed.
 *
 * ## An app that declares its paths (#Q3868)
 *
 * In a repository holding several apps, ancestry alone puts every quest on
 * every copy. When the deployed commit has a set kept for the copy's app
 * (the quests of the commits that touched the paths it declares), that set
 * is the live one. The whole-history set stays what "behind" is read
 * against: a done quest merged since the copy's last deploy counts whatever
 * it touched, because which paths a commit touches is only known once a
 * build of it is pushed.
 *
 * ⚠️ **Unknown is never empty.** A copy with no deployment, a deployment with
 * no `commitSha` (from before this epic, or bytes pushed with no commit), or a
 * commit with no set has an unknown set; "behind" and "not live" are never
 * claimed from an unknown or a partial one.
 *
 * A live set can hold thousands of quest numbers, so it is never bound into a
 * query: membership is tested in memory.
 *
 * Registered as the core registry's reader in its constructor, so Plan reads
 * liveness without importing this.
 */
export class LiveQuestService {
  /**
   * How far back "since" and the per-deployment diff look, like
   * `RollbackService.laterRuns`.
   */
  public static readonly HISTORY = 100;

  /**
   * Copies whose runs one read asks for: {@link HISTORY} each, so a read
   * stays within the `db.unbounded-read` limit of 1000 rows.
   */
  public static readonly COPIES_PER_READ = 10;

  protected readonly instances = $repository(appInstances);
  protected readonly runs = $repository(deployments);
  protected readonly builds = $inject(DeployedBuildService);
  protected readonly sets = $inject(CommitQuestSetService);
  protected readonly ancestry = $inject(CommitAncestryService);
  protected readonly registry = $inject(LiveQuestRegistry);
  protected readonly dt = $inject(DateTimeProvider);

  constructor() {
    this.registry.registerReader({
      whereLive: (projectId, number) => this.whereLive(projectId, number),
      projectLiveness: (projectId) => this.projectLiveness(projectId),
    });
  }

  /**
   * The live state of copies of a project: every copy, or the ones named.
   */
  public async states(
    projectId: number,
    instanceIds?: string[],
    reading?: Promise<RecordedLinks>,
  ): Promise<InstanceLiveState[]> {
    // The recorded commits (#Q5128) are read beside the copies, never after
    // them: a read that waits on another is one more D1 trip on quest_get.
    const linking = reading ?? this.recordedOf(projectId);
    const [rows] = await Promise.all([
      this.instances.findMany({
        where: { projectId: { eq: projectId } },
        columns: ["id", "app", "env"],
      }),
      linking,
    ]);
    const wanted = instanceIds ? new Set(instanceIds) : undefined;
    const copies = rows.filter((row) => !wanted || wanted.has(row.id));
    const builds = await this.builds.latest(copies.map((row) => row.id));
    const { sets, appSets } = await this.sets.setsAndAppSetsOf(
      projectId,
      [
        ...new Set(
          [...builds.values()].flatMap((build) =>
            build.commitSha ? [build.commitSha] : [],
          ),
        ),
      ],
      copies.flatMap((copy) => {
        const sha = builds.get(copy.id)?.commitSha;
        return sha ? [{ app: copy.app, sha }] : [];
      }),
    );
    const { recorded, links: linked } = await linking;
    for (const set of [...sets.values(), ...appSets.values()]) {
      set.numbers = this.withLinked(set.numbers, linked);
    }
    await this.withAncestry(projectId, copies, builds, sets, recorded, linked);

    return copies.map((copy) => this.buildState(copy, builds, sets, appSets));
  }

  protected buildState(
    copy: { id: string; app: string; env: string },
    builds: Map<string, DeployedBuild>,
    sets: Map<string, CommitQuests>,
    appSets: Map<string, CommitQuests & { paths: string }>,
  ): InstanceLiveState {
    const base = { instanceId: copy.id, app: copy.app, env: copy.env };
    const build = builds.get(copy.id);
    if (!build) {
      return { ...base, state: "unknown", reason: "never-deployed" };
    }
    const run = {
      ...base,
      deploymentId: build.deploymentId,
      dirty: build.dirty === true,
      ...(build.finishedAt ? { at: build.finishedAt } : {}),
    };
    if (!build.commitSha) {
      return { ...run, state: "unknown", reason: "no-commit" };
    }
    const whole = sets.get(build.commitSha.toLowerCase());
    const scoped = appSets.get(
      CommitQuestSetService.appKey(copy.app, build.commitSha),
    );
    const set = scoped ?? whole;
    if (!set) {
      return {
        ...run,
        commitSha: build.commitSha,
        state: "unknown",
        reason: "no-set",
      };
    }
    return {
      ...run,
      commitSha: build.commitSha,
      numbers: set.numbers,
      ...(scoped ? { scoped: true } : {}),
      ...(whole?.complete ? { merged: whole.numbers } : {}),
      state: set.complete ? "known" : "partial",
      ...(set.complete ? {} : { reason: "partial" as const }),
    };
  }

  /**
   * The copies running a quest's commits, with `dirty` and `since`.
   */
  public async whereLive(
    projectId: number,
    number: number,
  ): Promise<LiveQuestInstance[]> {
    return (await this.questLiveness(projectId, number)).instances;
  }

  /**
   * {@link whereLive}, with whether every deployed copy's set is known: one
   * read of the copies for both.
   */
  public async questLiveness(
    projectId: number,
    number: number,
  ): Promise<{ instances: LiveQuestInstance[]; settled: boolean }> {
    const reading = this.recordedOf(projectId);
    const states = await this.states(projectId, undefined, reading);
    const { links } = await reading;
    const carrying = states.filter((state) => state.numbers?.has(number));
    // Every carrying copy's history in one read of the runs and one of their
    // sets (#Q5347): three statements per copy made `quest_get` run 66.
    const histories = await this.histories(projectId, carrying, links);
    const live: LiveQuestInstance[] = [];
    for (const state of carrying) {
      const since = this.sinceIn(histories.get(state.instanceId) ?? [], number);
      live.push({
        instanceId: state.instanceId,
        app: state.app,
        env: state.env,
        dirty: state.dirty === true,
        ...(since ? { since } : {}),
      });
    }
    return { instances: live, settled: this.settled(states) };
  }

  /**
   * Liveness of several quests for post-deploy error verification (#Q5388):
   * one read of the project's copies and one batched read of their histories,
   * returning each carrying copy's `dirty`, `since`, and deployed `commitSha`,
   * the project's `sigilId -> instanceId` map, and whether every deployed
   * copy's commit set is known (`settled`).
   */
  public async verificationLiveness(
    projectId: number,
    questNumbers: readonly number[],
  ): Promise<QuestVerificationLiveness> {
    const byProject = await this.verificationLivenessMany(
      new Map([[projectId, questNumbers]]),
    );
    return (
      byProject.get(projectId) ?? {
        settled: true,
        byQuest: new Map(),
        sigilToInstanceId: new Map(),
      }
    );
  }

  /**
   * Batched variant of {@link verificationLiveness} across several projects
   * (#Q5543): reads `app_instances`, recorded quest commits, latest builds,
   * `commit_quest_sets`, commit ancestries, and deployment histories across
   * all requested projects in batched queries so multi-project error
   * verification never trips `db.repeated-query`.
   */
  public async verificationLivenessMany(
    requests: ReadonlyMap<number, readonly number[]>,
  ): Promise<Map<number, QuestVerificationLiveness>> {
    const out = new Map<number, QuestVerificationLiveness>();
    const uniqueQuestsByProject = new Map<number, number[]>();
    for (const [projectId, questNumbers] of requests) {
      const unique = [...new Set(questNumbers)];
      if (unique.length === 0) {
        out.set(projectId, {
          settled: true,
          byQuest: new Map(),
          sigilToInstanceId: new Map(),
        });
      } else {
        uniqueQuestsByProject.set(projectId, unique);
      }
    }
    const projectIds = [...uniqueQuestsByProject.keys()];
    if (projectIds.length === 0) {
      return out;
    }

    const [instanceRows, recordedByProject] = await Promise.all([
      this.instancesForProjects(projectIds),
      this.recordedOfMany(projectIds),
    ]);

    const copiesByProject = new Map<
      number,
      Array<{ id: string; app: string; env: string; sigilId?: string | null }>
    >(projectIds.map((id) => [id, []]));
    const sigilToInstanceIdByProject = new Map<number, Map<string, string>>(
      projectIds.map((id) => [id, new Map()]),
    );
    for (const row of instanceRows) {
      copiesByProject.get(row.projectId)?.push(row);
      if (row.sigilId) {
        sigilToInstanceIdByProject.get(row.projectId)?.set(row.sigilId, row.id);
      }
    }

    const builds = await this.builds.latest(instanceRows.map((row) => row.id));
    const setsByProject = await this.sets.setsAndAppSetsForProjects(
      projectIds.map((projectId) => {
        const copies = copiesByProject.get(projectId) ?? [];
        const shas = [
          ...new Set(
            copies.flatMap((copy) => {
              const sha = builds.get(copy.id)?.commitSha;
              return sha ? [sha] : [];
            }),
          ),
        ];
        const pairs = copies.flatMap((copy) => {
          const sha = builds.get(copy.id)?.commitSha;
          return sha ? [{ app: copy.app, sha }] : [];
        });
        return { projectId, shas, pairs };
      }),
    );

    const linksByProject = new Map<number, QuestLinks>();
    for (const projectId of projectIds) {
      const recordedLinks = recordedByProject.get(projectId) ?? {
        recorded: [],
        links: new Map(),
      };
      linksByProject.set(projectId, recordedLinks.links);
      const projectSets = setsByProject.get(projectId);
      if (!projectSets) continue;
      for (const set of [
        ...projectSets.sets.values(),
        ...projectSets.appSets.values(),
      ]) {
        set.numbers = this.withLinked(set.numbers, recordedLinks.links);
      }
    }

    await this.withAncestryMany(
      projectIds,
      copiesByProject,
      builds,
      setsByProject,
      recordedByProject,
    );

    const statesByProject = new Map<number, InstanceLiveState[]>();
    const carryingByProject = new Map<number, InstanceLiveState[]>();
    const allCarrying: Array<{
      projectId: number;
      instanceId: string;
      app: string;
    }> = [];

    for (const projectId of projectIds) {
      const copies = copiesByProject.get(projectId) ?? [];
      const projectSets = setsByProject.get(projectId) ?? {
        sets: new Map(),
        appSets: new Map(),
      };
      const states = copies.map((copy) =>
        this.buildState(copy, builds, projectSets.sets, projectSets.appSets),
      );
      statesByProject.set(projectId, states);
      const unique = uniqueQuestsByProject.get(projectId)!;
      const carrying = states.filter(
        (state) => state.numbers && unique.some((n) => state.numbers?.has(n)),
      );
      carryingByProject.set(projectId, carrying);
      for (const state of carrying) {
        allCarrying.push({
          projectId,
          instanceId: state.instanceId,
          app: state.app,
        });
      }
    }

    const histories = await this.historiesMany(allCarrying, linksByProject);

    for (const projectId of projectIds) {
      const states = statesByProject.get(projectId) ?? [];
      const carrying = carryingByProject.get(projectId) ?? [];
      const unique = uniqueQuestsByProject.get(projectId)!;
      const byQuest = new Map<number, Map<string, QuestVerificationInstance>>();
      for (const number of unique) {
        const copies = new Map<string, QuestVerificationInstance>();
        for (const state of carrying) {
          if (!state.numbers?.has(number)) continue;
          const since = this.sinceIn(
            histories.get(state.instanceId) ?? [],
            number,
          );
          copies.set(state.instanceId, {
            instanceId: state.instanceId,
            app: state.app,
            env: state.env,
            dirty: state.dirty === true,
            ...(since ? { since } : {}),
            ...(state.commitSha ? { commitSha: state.commitSha } : {}),
          });
        }
        if (copies.size > 0) {
          byQuest.set(number, copies);
        }
      }
      out.set(projectId, {
        settled: this.settled(states),
        byQuest,
        sigilToInstanceId:
          sigilToInstanceIdByProject.get(projectId) ?? new Map(),
      });
    }

    return out;
  }

  protected async instancesForProjects(projectIds: readonly number[]): Promise<
    Array<{
      id: string;
      projectId: number;
      app: string;
      env: string;
      sigilId?: string | null;
    }>
  > {
    const rows: Array<{
      id: string;
      projectId: number;
      app: string;
      env: string;
      sigilId?: string | null;
    }> = [];
    for (const chunk of chunkList(projectIds, 100)) {
      rows.push(
        ...(await this.instances.findMany({
          where: {
            projectId:
              chunk.length === 1
                ? { eq: chunk[0] as number }
                : { inArray: chunk },
          },
          columns: ["id", "projectId", "app", "env", "sigilId"],
        })),
      );
    }
    return rows;
  }

  protected async recordedOfMany(
    projectIds: readonly number[],
  ): Promise<Map<number, RecordedLinks>> {
    const byProject = await this.registry.recordedCommitsMany(projectIds);
    const out = new Map<number, RecordedLinks>();
    for (const projectId of projectIds) {
      const recorded = byProject.get(projectId) ?? [];
      out.set(projectId, { recorded, links: this.links(recorded) });
    }
    return out;
  }

  /**
   * A copy Lore never deployed (an app it only hears from) has no liveness
   * at all and is out of scope; every copy it HAS deployed must be known for
   * "not live anywhere" to be claimed.
   */
  protected settled(states: InstanceLiveState[]): boolean {
    return states.every(
      (state) => state.reason === "never-deployed" || state.state === "known",
    );
  }

  /**
   * Every copy's live set at once, for a list of quests: one read of the
   * newest runs and one of their sets, whatever the number of quests.
   */
  public async projectLiveness(projectId: number): Promise<ProjectLiveness> {
    const states = await this.states(projectId);
    const live = new Map<number, LiveQuestInstance[]>();
    for (const state of states) {
      for (const n of state.numbers ?? []) {
        const entry: LiveQuestInstance = {
          instanceId: state.instanceId,
          app: state.app,
          env: state.env,
          dirty: state.dirty === true,
        };
        const list = live.get(n);
        if (list) {
          list.push(entry);
        } else {
          live.set(n, [entry]);
        }
      }
    }
    return { live, settled: this.settled(states) };
  }

  /**
   * One copy: its live set, what it is behind, and what each of its recent
   * succeeded deployments put live and took down.
   */
  public async instance(
    projectId: number,
    instanceId: string,
  ): Promise<InstanceLiveDetail | undefined> {
    const reading = this.recordedOf(projectId);
    const [state] = await this.states(projectId, [instanceId], reading);
    const { recorded, links } = await reading;
    if (!state) {
      return undefined;
    }
    const history = await this.history(projectId, state, links);
    const runs = history.runs.map((run, i): InstanceRunDiff => {
      const previous = history.runs[i + 1];
      const set = run.numbers;
      const before = previous?.numbers;
      if (!previous) {
        // The oldest run read: nothing to compare with.
        return { deploymentId: run.id, known: false };
      }
      if (!set || !before || run.paths !== previous.paths) {
        // No set, or two sets that answer different questions: one walked
        // with the app's paths and one over the whole history, or with
        // other paths. Their difference is not what the run changed.
        return { deploymentId: run.id, known: false };
      }
      return {
        deploymentId: run.id,
        known: run.complete && previous.complete,
        added: [...set].filter((n) => !before.has(n)).sort((a, b) => a - b),
        removed: [...before].filter((n) => !set.has(n)).sort((a, b) => a - b),
      };
    });

    let behind: number[] | undefined;
    if (state.merged) {
      const merged = state.merged;
      const first = (await this.firstCommitRuns([instanceId])).get(instanceId);
      behind = recorded
        .filter(
          (quest) => this.owedSince(quest, first) && !merged.has(quest.number),
        )
        .map((quest) => quest.number)
        .sort((a, b) => a - b);
    }

    return {
      ...state,
      live: state.numbers
        ? [...state.numbers].sort((a, b) => a - b)
        : undefined,
      behind,
      runs,
    };
  }

  /**
   * How many done quests each copy does not run yet, for the Apps list: one
   * read of the copies' newest runs, one of their sets and one of the
   * recorded commits, whatever the number of rows (#Q2682 timed out doing
   * otherwise). Only copies whose commit has a complete whole-history set
   * are in the map: an unknown or partial one has no count, never zero.
   *
   * ⚠️ Only quests completed since the copy first deployed a commit count
   * ({@link owedSince}). A quest whose recorded sha is in no history at all,
   * from a repository since merged into this one or a rewritten branch, was
   * otherwise behind on every copy for ever: 142 of them on a project whose
   * copies all ran the tip of `main`, which drowned any real count.
   */
  public async behindCounts(
    projectId: number,
    instanceIds: string[],
  ): Promise<Map<string, number>> {
    const reading = this.recordedOf(projectId);
    const known = (await this.states(projectId, instanceIds, reading)).filter(
      (state) => state.merged,
    );
    const { recorded } = await reading;
    if (known.length === 0) {
      return new Map();
    }
    const first = await this.firstCommitRuns(
      known.map((state) => state.instanceId),
    );
    const done = recorded.filter((quest) => quest.completed);
    return new Map(
      known.map((state) => {
        const since = first.get(state.instanceId);
        return [
          state.instanceId,
          done.filter(
            (quest) =>
              this.owedSince(quest, since) && !state.merged?.has(quest.number),
          ).length,
        ];
      }),
    );
  }

  /**
   * {@link links}, read for a project: one read of its recorded commits.
   */
  protected async linksOf(projectId: number): Promise<QuestLinks> {
    return (await this.recordedOf(projectId)).links;
  }

  /**
   * A project's recorded commits and their {@link links}: one read.
   */
  protected async recordedOf(projectId: number): Promise<RecordedLinks> {
    const recorded = await this.registry.recordedCommits(projectId);
    return { recorded, links: this.links(recorded) };
  }

  /**
   * Adds to each deployed commit's whole-history set the done quests whose
   * recorded commit is in its history although no stored set says so
   * (#Q5184): a commit linked to the quest after the push that walked it,
   * or one recorded with a message that does not name it. The repository
   * answers ({@link CommitAncestryService}), once per pair.
   *
   * Only the whole-history set gains them: which paths a commit linked
   * after the fact touched is not known, so a copy of an app that declares
   * its paths stops counting the quest behind without showing it live, and
   * the per-run history (`since`, a run's `+`) is the stored sets' alone.
   *
   * Only a quest a copy of that commit can be behind on is asked about
   * ({@link owedSince}), newest done first: a quest done before the copy
   * deployed anything is nothing it waits for, and asking about every such
   * quest at every deploy would cost a call each.
   */
  protected async withAncestry(
    projectId: number,
    copies: Array<{ id: string }>,
    builds: Map<string, { commitSha?: string | null }>,
    sets: Map<string, { numbers: Set<number> }>,
    recorded: RecordedQuestCommits[],
    links: QuestLinks,
  ): Promise<void> {
    const done = recorded.filter((quest) => quest.completed && !quest.landing);
    if (done.length === 0) return;
    // Each deployed commit, with the copies running it.
    const heads = new Map<string, string[]>();
    for (const copy of copies) {
      const head = builds.get(copy.id)?.commitSha?.toLowerCase();
      if (!head || !sets.has(head)) continue;
      heads.set(head, [...(heads.get(head) ?? []), copy.id]);
    }
    const outside = (head: string) =>
      done.filter((quest) => !sets.get(head)?.numbers.has(quest.number));
    if (![...heads.keys()].some((head) => outside(head).length > 0)) return;
    // Side by side: both are one statement. A project with no repository
    // still reads the answers its pushers kept (#Q5186).
    const [source, first] = await Promise.all([
      this.ancestry.source(projectId),
      this.firstCommitRuns([...heads.values()].flat()),
    ]);
    const asked = new Map<string, RecordedQuestCommits[]>();
    const pairs: Array<{ sha: string; head: string }> = [];
    for (const [head, ids] of heads) {
      const owed = outside(head)
        .filter((quest) =>
          ids.some((id) => this.owedSince(quest, first.get(id))),
        )
        .sort((a, b) =>
          (b.completedAt ?? "").localeCompare(a.completedAt ?? ""),
        );
      asked.set(head, owed);
      for (const quest of owed) {
        for (const sha of quest.shas) pairs.push({ sha, head });
      }
    }
    if (pairs.length === 0) return;

    const ancestors = await this.ancestry.ancestors(projectId, source, pairs);
    if (ancestors.size === 0) return;
    for (const [head, owed] of asked) {
      const set = sets.get(head);
      if (!set) continue;
      const found = owed.filter((quest) =>
        quest.shas.some((sha) =>
          ancestors.has(CommitAncestryService.key({ sha, head })),
        ),
      );
      if (found.length === 0) continue;
      const numbers = new Set(set.numbers);
      for (const quest of found) numbers.add(quest.number);
      // A quest linked to one now found is in the history too.
      set.numbers = this.withLinked(numbers, links);
    }
  }

  /**
   * Batched variant of {@link withAncestry} across several projects (#Q5543).
   */
  protected async withAncestryMany(
    projectIds: readonly number[],
    copiesByProject: Map<number, Array<{ id: string }>>,
    builds: Map<string, { commitSha?: string | null }>,
    setsByProject: Map<number, { sets: Map<string, { numbers: Set<number> }> }>,
    recordedByProject: Map<number, RecordedLinks>,
  ): Promise<void> {
    const pending: Array<{
      projectId: number;
      heads: Map<string, string[]>;
      done: RecordedQuestCommits[];
      sets: Map<string, { numbers: Set<number> }>;
      links: QuestLinks;
    }> = [];
    const allHeadCopyIds: string[] = [];

    for (const projectId of projectIds) {
      const recordedLinks = recordedByProject.get(projectId);
      const sets = setsByProject.get(projectId)?.sets;
      if (!recordedLinks || !sets) continue;
      const done = recordedLinks.recorded.filter(
        (quest) => quest.completed && !quest.landing,
      );
      if (done.length === 0) continue;
      const heads = new Map<string, string[]>();
      for (const copy of copiesByProject.get(projectId) ?? []) {
        const head = builds.get(copy.id)?.commitSha?.toLowerCase();
        if (!head || !sets.has(head)) continue;
        heads.set(head, [...(heads.get(head) ?? []), copy.id]);
      }
      const hasOutside = [...heads.keys()].some((head) =>
        done.some((quest) => !sets.get(head)?.numbers.has(quest.number)),
      );
      if (!hasOutside) continue;
      pending.push({
        projectId,
        heads,
        done,
        sets,
        links: recordedLinks.links,
      });
      allHeadCopyIds.push(...[...heads.values()].flat());
    }

    if (pending.length === 0) return;

    const [sources, first] = await Promise.all([
      this.ancestry.sources(pending.map((p) => p.projectId)),
      this.firstCommitRuns(allHeadCopyIds),
    ]);

    const askedByProject = new Map<
      number,
      Map<string, RecordedQuestCommits[]>
    >();
    const ancestryRequests: Array<{
      projectId: number;
      source: ReturnType<typeof sources.get>;
      pairs: Array<{ sha: string; head: string }>;
    }> = [];

    for (const item of pending) {
      const asked = new Map<string, RecordedQuestCommits[]>();
      const pairs: Array<{ sha: string; head: string }> = [];
      for (const [head, ids] of item.heads) {
        const owed = item.done
          .filter(
            (quest) =>
              !item.sets.get(head)?.numbers.has(quest.number) &&
              ids.some((id) => this.owedSince(quest, first.get(id))),
          )
          .sort((a, b) =>
            (b.completedAt ?? "").localeCompare(a.completedAt ?? ""),
          );
        asked.set(head, owed);
        for (const quest of owed) {
          for (const sha of quest.shas) pairs.push({ sha, head });
        }
      }
      if (pairs.length > 0) {
        askedByProject.set(item.projectId, asked);
        ancestryRequests.push({
          projectId: item.projectId,
          source: sources.get(item.projectId),
          pairs,
        });
      }
    }

    if (ancestryRequests.length === 0) return;

    const ancestorsByProject =
      await this.ancestry.ancestorsMany(ancestryRequests);
    for (const item of pending) {
      const asked = askedByProject.get(item.projectId);
      const ancestors = ancestorsByProject.get(item.projectId);
      if (!asked || !ancestors || ancestors.size === 0) continue;
      for (const [head, owed] of asked) {
        const set = item.sets.get(head);
        if (!set) continue;
        const found = owed.filter((quest) =>
          quest.shas.some((sha) =>
            ancestors.has(CommitAncestryService.key({ sha, head })),
          ),
        );
        if (found.length === 0) continue;
        const numbers = new Set(set.numbers);
        for (const quest of found) numbers.add(quest.number);
        set.numbers = this.withLinked(numbers, item.links);
      }
    }
  }

  /**
   * Who each quest's commits linked after the fact point at (#Q5128): the
   * other quests named by their messages, and the other quests recording
   * the same sha. A push never reaches such a quest unless its walk reads
   * that commit, and a link made after the push reaches no set at all.
   */
  protected links(recorded: RecordedQuestCommits[]): QuestLinks {
    const owners = new Map<string, Array<{ sha: string; number: number }>>();
    for (const quest of recorded) {
      // Only a quest's own commits make it an owner: a commit linked to two
      // quests after the fact must not vouch for either.
      const linked = new Set(quest.linkedShas ?? []);
      for (const sha of quest.shas) {
        if (linked.has(sha)) continue;
        const key = sha.slice(0, 7);
        const list = owners.get(key);
        const entry = { sha, number: quest.number };
        if (list) {
          list.push(entry);
        } else {
          owners.set(key, [entry]);
        }
      }
    }
    const links: QuestLinks = new Map();
    for (const quest of recorded) {
      const to = new Set(quest.linkedTo ?? []);
      for (const sha of quest.linkedShas ?? []) {
        for (const owner of owners.get(sha.slice(0, 7)) ?? []) {
          const same =
            owner.sha.length < sha.length
              ? sha.startsWith(owner.sha)
              : owner.sha.startsWith(sha);
          if (same) {
            to.add(owner.number);
          }
        }
      }
      to.delete(quest.number);
      if (to.size > 0) {
        links.set(quest.number, to);
      }
    }
    return links;
  }

  /**
   * A set with every quest whose linked commit belongs to a quest of it
   * (#Q5128): a triage that closes a duplicate on the commit that fixed the
   * original puts the duplicate wherever the original runs.
   */
  protected withLinked(numbers: Set<number>, links: QuestLinks): Set<number> {
    if (links.size === 0) {
      return numbers;
    }
    const extended = new Set(numbers);
    for (const [number, to] of links) {
      if (extended.has(number)) {
        continue;
      }
      for (const other of to) {
        if (numbers.has(other)) {
          extended.add(number);
          break;
        }
      }
    }
    return extended;
  }

  /**
   * Whether a copy can be behind on a quest at all: the quest is completed,
   * and not before the copy first deployed a commit. What was done before
   * that is not something this copy was ever waiting for. A quest with no
   * completion time counts, as does every quest on a copy with no such run.
   * A quest still landing (its pull request open, #Q5221) never counts: no
   * deploy can ship commits the default branch has not merged.
   */
  protected owedSince(
    quest: RecordedQuestCommits,
    since: number | undefined,
  ): boolean {
    if (!quest.completed || quest.landing) {
      return false;
    }
    if (since === undefined || !quest.completedAt) {
      return true;
    }
    return this.dt.of(quest.completedAt).valueOf() >= since;
  }

  /**
   * When each copy's oldest succeeded deployment of a known commit was
   * created, as an instant: one grouped read, whatever the number of copies.
   */
  protected async firstCommitRuns(
    instanceIds: string[],
  ): Promise<Map<string, number>> {
    const unique = [...new Set(instanceIds)];
    if (unique.length === 0) {
      return new Map();
    }
    const first = new Map<string, number>();
    for (const chunk of chunkList(unique, 500)) {
      const oldest = await this.runs.aggregate({
        select: { instanceId: true, createdAt: { min: true } },
        where: {
          instanceId: { inArray: chunk },
          status: { eq: "succeeded" },
          commitSha: { isNotNull: true },
        },
        groupBy: ["instanceId"],
      });
      for (const row of oldest) {
        if (row.createdAt.min) {
          // An aggregate's `min` comes back in the driver's own format.
          first.set(row.instanceId, this.dt.of(row.createdAt.min).valueOf());
        }
      }
    }
    return first;
  }

  /**
   * The finish time of the oldest deployment in the newest unbroken run of
   * succeeded deployments carrying the quest, in a copy's history (newest
   * first, bounded at {@link HISTORY}).
   */
  protected sinceIn(runs: HistoryRun[], number: number): string | undefined {
    let since: string | undefined;
    for (const run of runs) {
      if (!run.numbers?.has(number)) {
        break;
      }
      since = run.finishedAt ?? run.createdAt;
    }
    return since;
  }

  /**
   * A copy's newest succeeded runs, newest first, each with its commit's
   * set: the one kept for the copy's app when there is one, the
   * whole-history one otherwise, as {@link states} reads the live set.
   */
  protected async history(
    projectId: number,
    copy: { instanceId: string; app: string },
    links?: QuestLinks,
  ): Promise<{ runs: HistoryRun[] }> {
    const runs = await this.histories(projectId, [copy], links);
    return { runs: runs.get(copy.instanceId) ?? [] };
  }

  /**
   * {@link history} for several copies at once (#Q5347): their runs in one
   * read per {@link COPIES_PER_READ} copies, then one read of the
   * whole-history sets and one of the app sets, whatever the number of
   * copies.
   *
   * A read asks for up to {@link HISTORY} runs per copy in all, so it never
   * returns more than the `db.unbounded-read` limit. A copy that got fewer
   * than its share from a full read may have lost its older runs to a busier
   * copy's, and is read again alone.
   */
  protected async histories(
    projectId: number,
    copies: Array<{ instanceId: string; app: string }>,
    links?: QuestLinks,
  ): Promise<Map<string, HistoryRun[]>> {
    const out = new Map<string, HistoryRun[]>();
    if (copies.length === 0) {
      return out;
    }
    const ids = [...new Set(copies.map((copy) => copy.instanceId))];
    const read = (instanceIds: string[]) =>
      this.runs.findMany({
        where: {
          projectId: { eq: projectId },
          instanceId:
            instanceIds.length === 1
              ? { eq: instanceIds[0] as string }
              : { inArray: instanceIds },
          status: { eq: "succeeded" },
        },
        columns: ["id", "instanceId", "commitSha", "finishedAt", "createdAt"],
        orderBy: [{ column: "createdAt", direction: "desc" }],
        limit: LiveQuestService.HISTORY * instanceIds.length,
      });
    type Run = Awaited<ReturnType<typeof read>>[number];
    const byCopy = new Map<string, Run[]>(ids.map((id) => [id, []]));
    const keep = (rows: Run[]) => {
      for (const row of rows) {
        const list = byCopy.get(row.instanceId);
        if (list && list.length < LiveQuestService.HISTORY) {
          list.push(row);
        }
      }
    };
    const short: string[] = [];
    for (let i = 0; i < ids.length; i += LiveQuestService.COPIES_PER_READ) {
      const chunk = ids.slice(i, i + LiveQuestService.COPIES_PER_READ);
      const rows = await read(chunk);
      keep(rows);
      if (
        chunk.length > 1 &&
        rows.length === LiveQuestService.HISTORY * chunk.length
      ) {
        short.push(
          ...chunk.filter(
            (id) => (byCopy.get(id)?.length ?? 0) < LiveQuestService.HISTORY,
          ),
        );
      }
    }
    for (const id of short) {
      byCopy.set(id, []);
      keep(await read([id]));
    }

    const shas = [
      ...new Set(
        [...byCopy.values()].flatMap((list) =>
          list.flatMap((row) => (row.commitSha ? [row.commitSha] : [])),
        ),
      ),
    ];
    const pairs = new Map<string, { app: string; sha: string }>();
    for (const copy of copies) {
      for (const row of byCopy.get(copy.instanceId) ?? []) {
        if (!row.commitSha) continue;
        pairs.set(CommitQuestSetService.appKey(copy.app, row.commitSha), {
          app: copy.app,
          sha: row.commitSha,
        });
      }
    }
    const [{ sets, appSets }, linked] = await Promise.all([
      this.sets.setsAndAppSetsOf(projectId, shas, [...pairs.values()]),
      links ?? this.linksOf(projectId),
    ]);
    for (const set of [...sets.values(), ...appSets.values()]) {
      set.numbers = this.withLinked(set.numbers, linked);
    }
    for (const copy of copies) {
      out.set(
        copy.instanceId,
        (byCopy.get(copy.instanceId) ?? []).map((row) => {
          const scoped = row.commitSha
            ? appSets.get(CommitQuestSetService.appKey(copy.app, row.commitSha))
            : undefined;
          const set =
            scoped ??
            (row.commitSha ? sets.get(row.commitSha.toLowerCase()) : undefined);
          return {
            id: row.id,
            createdAt: row.createdAt,
            ...(row.finishedAt ? { finishedAt: row.finishedAt } : {}),
            ...(set ? { numbers: set.numbers } : {}),
            complete: set?.complete === true,
            paths: scoped?.paths ?? "",
          };
        }),
      );
    }
    return out;
  }

  /**
   * Batched variant of {@link histories} across copies belonging to several
   * projects (#Q5543): chunks deployment history reads across all copies and
   * fetches every project's whole-history and app-scoped commit sets in one
   * batched query.
   */
  protected async historiesMany(
    copies: ReadonlyArray<{
      projectId: number;
      instanceId: string;
      app: string;
    }>,
    linksByProject: Map<number, QuestLinks>,
  ): Promise<Map<string, HistoryRun[]>> {
    const out = new Map<string, HistoryRun[]>();
    if (copies.length === 0) {
      return out;
    }
    const ids = [...new Set(copies.map((copy) => copy.instanceId))];
    const read = (instanceIds: string[]) =>
      this.runs.findMany({
        where: {
          instanceId:
            instanceIds.length === 1
              ? { eq: instanceIds[0] as string }
              : { inArray: instanceIds },
          status: { eq: "succeeded" },
        },
        columns: ["id", "instanceId", "commitSha", "finishedAt", "createdAt"],
        orderBy: [{ column: "createdAt", direction: "desc" }],
        limit: LiveQuestService.HISTORY * instanceIds.length,
      });
    type Run = Awaited<ReturnType<typeof read>>[number];
    const byCopy = new Map<string, Run[]>(ids.map((id) => [id, []]));
    const keep = (rows: Run[]) => {
      for (const row of rows) {
        const list = byCopy.get(row.instanceId);
        if (list && list.length < LiveQuestService.HISTORY) {
          list.push(row);
        }
      }
    };
    const short: string[] = [];
    for (let i = 0; i < ids.length; i += LiveQuestService.COPIES_PER_READ) {
      const chunk = ids.slice(i, i + LiveQuestService.COPIES_PER_READ);
      const rows = await read(chunk);
      keep(rows);
      if (
        chunk.length > 1 &&
        rows.length === LiveQuestService.HISTORY * chunk.length
      ) {
        short.push(
          ...chunk.filter(
            (id) => (byCopy.get(id)?.length ?? 0) < LiveQuestService.HISTORY,
          ),
        );
      }
    }
    for (const id of short) {
      byCopy.set(id, []);
      keep(await read([id]));
    }

    const byProject = new Map<
      number,
      { shas: Set<string>; pairs: Map<string, { app: string; sha: string }> }
    >();
    for (const copy of copies) {
      let bucket = byProject.get(copy.projectId);
      if (!bucket) {
        bucket = { shas: new Set(), pairs: new Map() };
        byProject.set(copy.projectId, bucket);
      }
      for (const row of byCopy.get(copy.instanceId) ?? []) {
        if (!row.commitSha) continue;
        bucket.shas.add(row.commitSha);
        bucket.pairs.set(
          CommitQuestSetService.appKey(copy.app, row.commitSha),
          {
            app: copy.app,
            sha: row.commitSha,
          },
        );
      }
    }

    const setsByProject = await this.sets.setsAndAppSetsForProjects(
      [...byProject.entries()].map(([projectId, bucket]) => ({
        projectId,
        shas: [...bucket.shas],
        pairs: [...bucket.pairs.values()],
      })),
    );
    for (const [projectId, projectSets] of setsByProject) {
      const linked = linksByProject.get(projectId) ?? new Map();
      for (const set of [
        ...projectSets.sets.values(),
        ...projectSets.appSets.values(),
      ]) {
        set.numbers = this.withLinked(set.numbers, linked);
      }
    }

    for (const copy of copies) {
      const projectSets = setsByProject.get(copy.projectId);
      out.set(
        copy.instanceId,
        (byCopy.get(copy.instanceId) ?? []).map((row) => {
          const scoped =
            row.commitSha && projectSets
              ? projectSets.appSets.get(
                  CommitQuestSetService.appKey(copy.app, row.commitSha),
                )
              : undefined;
          const set =
            scoped ??
            (row.commitSha && projectSets
              ? projectSets.sets.get(row.commitSha.toLowerCase())
              : undefined);
          return {
            id: row.id,
            createdAt: row.createdAt,
            ...(row.finishedAt ? { finishedAt: row.finishedAt } : {}),
            ...(set ? { numbers: set.numbers } : {}),
            complete: set?.complete === true,
            paths: scoped?.paths ?? "",
          };
        }),
      );
    }
    return out;
  }
}

/**
 * Each quest with commits linked after the fact, to the quests those
 * commits belong to.
 */
type QuestLinks = Map<number, Set<number>>;

/**
 * A project's recorded commits, read once, with their links.
 */
interface RecordedLinks {
  recorded: RecordedQuestCommits[];
  links: QuestLinks;
}

interface HistoryRun {
  id: string;
  createdAt: string;
  finishedAt?: string;
  numbers?: Set<number>;
  complete: boolean;
  /**
   * The paths the set was walked with, or `""` for the whole history.
   */
  paths: string;
}

/**
 * Why a copy's set is not known: it never deployed, its run carries no
 * commit, the commit has no set, or the set is partial.
 */
export type LiveSetReason =
  | "never-deployed"
  | "no-commit"
  | "no-set"
  | "partial";

export interface InstanceLiveState {
  instanceId: string;
  app: string;
  env: string;
  /**
   * `known` is a complete set; `partial` one resting on an incomplete
   * history; `unknown` no set at all.
   */
  state: "known" | "partial" | "unknown";
  reason?: LiveSetReason;
  deploymentId?: string;
  commitSha?: string;
  dirty?: boolean;
  /**
   * When the current deployment finished.
   */
  at?: string;
  /**
   * The live set: the quests of the commits that touched the app's paths
   * when {@link scoped}, every quest in the commit's history otherwise.
   */
  numbers?: Set<number>;
  /**
   * The live set was walked with the paths the app declares (#Q3868).
   */
  scoped?: boolean;
  /**
   * Every quest in the deployed commit's history, whatever it touched, and
   * only when that set is complete: what "behind" is read against.
   */
  merged?: Set<number>;
}

export interface InstanceRunDiff {
  deploymentId: string;
  /**
   * Both sets known and complete. A diff against a partial set is shown
   * with care, and none is claimed against an unknown one.
   */
  known: boolean;
  added?: number[];
  removed?: number[];
}

export interface InstanceLiveDetail extends InstanceLiveState {
  live?: number[];
  /**
   * The project's completed quests with at least one recorded commit, minus
   * the live set. Only for a known set.
   */
  behind?: number[];
  runs: InstanceRunDiff[];
}

export interface QuestVerificationInstance {
  instanceId: string;
  app: string;
  env: string;
  dirty: boolean;
  since?: string;
  commitSha?: string;
}

export interface QuestVerificationLiveness {
  settled: boolean;
  byQuest: Map<number, Map<string, QuestVerificationInstance>>;
  sigilToInstanceId: Map<string, string>;
}
