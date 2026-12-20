import {
  chunkList,
  GitHubClient,
  LiveQuestRegistry,
  ProjectRepositoryService,
} from "@lore/core/api";
import type { ProjectRepository } from "@lore/core/schemas";
import { $inject } from "alepha";
import { BackgroundTaskProvider } from "alepha/background";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";

import { commitAncestries } from "../entities/commitAncestries.ts";
import { CommitQuestSetService } from "./CommitQuestSetService.ts";

/**
 * One question: is this recorded commit in that deployed commit's history?
 */
export interface AncestryPair {
  /**
   * The sha recorded on a quest, 7 to 40 characters.
   */
  sha: string;
  /**
   * The deployed commit.
   */
  head: string;
}

/**
 * Asks where Lore cannot answer from a stored set. The default asks the
 * project's connected GitHub repository; a project with none answers
 * nothing, which leaves its quests where the stored sets put them.
 */
export class CommitAncestryLookup {
  protected readonly repositories = $inject(ProjectRepositoryService);
  protected readonly client = $inject(GitHubClient);

  /**
   * Where to ask for the project, or `undefined` when it has nowhere: one
   * statement, and the end of it for a project with no repository.
   */
  public async source(projectId: number): Promise<AncestrySource | undefined> {
    const connection = await this.repositories.connectionOf(projectId);
    return connection ? { connection } : undefined;
  }

  /**
   * Batched variant of {@link source} across several projects (#Q5543).
   */
  public async sources(
    projectIds: number[],
  ): Promise<Map<number, AncestrySource>> {
    const out = new Map<number, AncestrySource>();
    const unique = [...new Set(projectIds)];
    if (unique.length === 0) return out;
    if (this.source !== CommitAncestryLookup.prototype.source) {
      for (const projectId of unique) {
        const found = await this.source(projectId);
        if (found) out.set(projectId, found);
      }
      return out;
    }
    const connections = await this.repositories.connectionsOf(unique);
    for (const [projectId, connection] of connections) {
      out.set(projectId, { connection });
    }
    return out;
  }

  /**
   * The answer to each pair, `undefined` for a pair this cannot answer yet
   * (GitHub out of reach, a head it does not hold): never stored, asked
   * again later. The pairs are asked side by side.
   */
  public async lookup(
    source: AncestrySource,
    pairs: AncestryPair[],
  ): Promise<Array<boolean | undefined>> {
    const { connection } = source;
    const token = await this.repositories.readToken(connection);
    return await Promise.all(
      pairs.map((pair) =>
        this.client
          .isAncestor(token, connection, pair.sha, pair.head)
          .catch(() => undefined),
      ),
    );
  }
}

/**
 * Where a lookup asks, as {@link CommitAncestryLookup.source} found it.
 */
export interface AncestrySource {
  connection: ProjectRepository;
}

/**
 * Whether a quest's recorded commit is in a deployed commit's history, for
 * the commits no stored set holds (#Q5184): one linked to the quest after
 * the push that walked it, or recorded with a message that no longer names
 * it. Without this, the copy running such a commit counts the quest behind
 * for ever.
 *
 * Every answer is kept (`commit_ancestries`): ancestry never changes, so a
 * pair is asked once.
 *
 * ⚠️ **A read never waits on GitHub** (#Q5191). It answers from the stored
 * rows only; the pairs it does not know are asked in the background, at most
 * {@link MAX_LOOKUPS} at a time, and the next read counts their answers.
 * Until then a quest is counted where the stored sets put them. Asking inline
 * made the quest list with live data take seven seconds, on every read, for
 * a deployed head GitHub does not hold, whose answer is never kept.
 *
 * ⚠️ A pair GitHub could not answer is not asked again before
 * {@link RETRY_AFTER_MS} in this isolate, and a pair being asked is not asked
 * twice, so a page read in a loop costs no GitHub quota.
 *
 * The caller asks {@link source} first (one statement, and the end of it for
 * a project with no repository), and a read whose pairs are all known costs
 * one more.
 */
export class CommitAncestryService {
  /**
   * New pairs asked per read, so one page waits on a bounded number of
   * GitHub calls however many quests are behind.
   */
  public static readonly MAX_LOOKUPS = 10;

  /**
   * How long a pair GitHub could not answer waits before it is asked again.
   */
  public static readonly RETRY_AFTER_MS = 10 * 60 * 1000;

  /**
   * The most recorded shas a push answer asks the pusher about (#Q5186).
   */
  public static readonly MAX_PENDING = 100;

  protected readonly log = $logger();
  protected readonly rows = $repository(commitAncestries);
  protected readonly registry = $inject(LiveQuestRegistry);
  protected readonly sets = $inject(CommitQuestSetService);
  protected readonly lookups = $inject(CommitAncestryLookup);
  protected readonly background = $inject(BackgroundTaskProvider);
  protected readonly dt = $inject(DateTimeProvider);

  /**
   * Keys being asked now, by a background lookup not yet done.
   */
  protected readonly asking = new Set<string>();

  protected static readonly MAX_UNANSWERED = 2_000;

  /**
   * Keys GitHub could not answer, to the instant they may be asked again.
   * Bounded and swept so expired misses do not accumulate indefinitely (#Q5688).
   */
  protected readonly unanswered = new Map<string, number>();

  protected rememberUnanswered(key: string, retryAt: number): void {
    const now = this.dt.nowMillis();
    this.unanswered.delete(key);
    if (this.unanswered.size >= CommitAncestryService.MAX_UNANSWERED) {
      for (const [k, until] of this.unanswered) {
        if (until <= now) this.unanswered.delete(k);
      }
      while (this.unanswered.size >= CommitAncestryService.MAX_UNANSWERED) {
        const oldest = this.unanswered.keys().next().value;
        if (oldest === undefined) break;
        this.unanswered.delete(oldest);
      }
    }
    this.unanswered.set(key, retryAt);
  }

  /**
   * Where the project's ancestry is asked, or `undefined`: a project with no
   * connected repository has none beyond its stored sets.
   */
  public async source(projectId: number): Promise<AncestrySource | undefined> {
    return await this.lookups.source(projectId);
  }

  /**
   * Batched variant of {@link source} across several projects (#Q5543).
   */
  public async sources(
    projectIds: number[],
  ): Promise<Map<number, AncestrySource>> {
    return await this.lookups.sources(projectIds);
  }

  public static key(pair: AncestryPair): string {
    return `${pair.head.toLowerCase()}:${pair.sha.toLowerCase()}`;
  }

  /**
   * The keys ({@link key}) of the pairs whose sha is in its head's history,
   * from the kept answers: GitHub's, or a pusher's (#Q5186). Without a
   * `source` nothing new is asked.
   */
  public async ancestors(
    projectId: number,
    source: AncestrySource | undefined,
    pairs: AncestryPair[],
  ): Promise<Set<string>> {
    const wanted = new Map<string, AncestryPair>();
    for (const pair of pairs) {
      const normal = {
        sha: pair.sha.toLowerCase(),
        head: pair.head.toLowerCase(),
      };
      wanted.set(CommitAncestryService.key(normal), normal);
    }
    const found = new Set<string>();
    if (wanted.size === 0) return found;

    // By head: a read names one deployed commit per copy, a handful, where
    // the recorded shas grow with the project.
    const heads = [...new Set([...wanted.values()].map((pair) => pair.head))];
    const known = await this.rows.findMany({
      where: {
        projectId: { eq: projectId },
        headSha: { inArray: heads },
      },
      columns: ["commitSha", "headSha", "ancestor"],
    });
    const asked = new Set<string>();
    for (const row of known) {
      const key = CommitAncestryService.key({
        sha: row.commitSha,
        head: row.headSha,
      });
      if (!wanted.has(key)) continue;
      asked.add(key);
      if (row.ancestor) found.add(key);
    }

    if (!source) return found;
    const now = this.dt.nowMillis();
    const missing = [...wanted.entries()]
      .filter(
        ([key]) =>
          !asked.has(key) &&
          !this.asking.has(key) &&
          (this.unanswered.get(key) ?? 0) <= now,
      )
      .slice(0, CommitAncestryService.MAX_LOOKUPS);
    if (missing.length > 0) {
      for (const [key] of missing) this.asking.add(key);
      this.background.defer(() => this.ask(projectId, source, missing));
    }
    return found;
  }

  /**
   * Batched variant of {@link ancestors} across several projects (#Q5543):
   * reads stored `commit_ancestries` in one batched query across all
   * projects and heads, then defers missing lookups per project.
   */
  public async ancestorsMany(
    requests: ReadonlyArray<{
      projectId: number;
      source: AncestrySource | undefined;
      pairs: AncestryPair[];
    }>,
  ): Promise<Map<number, Set<string>>> {
    const out = new Map<number, Set<string>>();
    const wantedByProject = new Map<number, Map<string, AncestryPair>>();
    const sourceByProject = new Map<number, AncestrySource | undefined>();
    const allHeads = new Set<string>();

    for (const req of requests) {
      let wanted = wantedByProject.get(req.projectId);
      if (!wanted) {
        wanted = new Map();
        wantedByProject.set(req.projectId, wanted);
        out.set(req.projectId, new Set());
      }
      sourceByProject.set(req.projectId, req.source);
      for (const pair of req.pairs) {
        const normal = {
          sha: pair.sha.toLowerCase(),
          head: pair.head.toLowerCase(),
        };
        wanted.set(CommitAncestryService.key(normal), normal);
        allHeads.add(normal.head);
      }
    }

    const projectIds = [...wantedByProject.keys()].filter(
      (id) => (wantedByProject.get(id)?.size ?? 0) > 0,
    );
    if (projectIds.length === 0 || allHeads.size === 0) {
      return out;
    }

    const askedByProject = new Map<number, Set<string>>(
      projectIds.map((id) => [id, new Set()]),
    );
    const headList = [...allHeads];

    for (const projectChunk of chunkList(projectIds, 100)) {
      for (const headChunk of chunkList(headList, 100)) {
        const known = await this.rows.findMany({
          where: {
            projectId:
              projectChunk.length === 1
                ? { eq: projectChunk[0] as number }
                : { inArray: projectChunk },
            headSha: { inArray: headChunk },
          },
          columns: ["projectId", "commitSha", "headSha", "ancestor"],
        });
        for (const row of known) {
          const wanted = wantedByProject.get(row.projectId);
          if (!wanted) continue;
          const key = CommitAncestryService.key({
            sha: row.commitSha,
            head: row.headSha,
          });
          if (!wanted.has(key)) continue;
          askedByProject.get(row.projectId)?.add(key);
          if (row.ancestor) {
            out.get(row.projectId)?.add(key);
          }
        }
      }
    }

    const now = this.dt.nowMillis();
    for (const projectId of projectIds) {
      const source = sourceByProject.get(projectId);
      if (!source) continue;
      const wanted = wantedByProject.get(projectId)!;
      const asked = askedByProject.get(projectId)!;
      const missing = [...wanted.entries()]
        .filter(
          ([key]) =>
            !asked.has(key) &&
            !this.asking.has(key) &&
            (this.unanswered.get(key) ?? 0) <= now,
        )
        .slice(0, CommitAncestryService.MAX_LOOKUPS);
      if (missing.length > 0) {
        for (const [key] of missing) this.asking.add(key);
        this.background.defer(() => this.ask(projectId, source, missing));
      }
    }

    return out;
  }

  /**
   * The push side (#Q5186): the shas recorded on done quests that the
   * pushed commit's set lacks and no kept answer covers, for the pusher to
   * test with `git merge-base --is-ancestor`. The newest done first, at
   * most {@link MAX_PENDING}: a project with no repository Lore can ask
   * learns it from the pusher's own clone. A quest still landing is left
   * out: its commits are on no branch the default branch merged.
   */
  public async pending(
    projectId: number,
    commitSha: string,
    numbers: Set<number>,
    max = CommitAncestryService.MAX_PENDING,
  ): Promise<string[]> {
    const head = commitSha.toLowerCase();
    const recorded = (await this.registry.recordedCommits(projectId))
      .filter(
        (quest) =>
          quest.completed && !quest.landing && !numbers.has(quest.number),
      )
      .sort((a, b) => (b.completedAt ?? "").localeCompare(a.completedAt ?? ""));
    if (recorded.length === 0) return [];
    const known = new Set(
      (
        await this.rows.findMany({
          where: { projectId: { eq: projectId }, headSha: { eq: head } },
          columns: ["commitSha"],
        })
      ).map((row) => row.commitSha),
    );
    const out: string[] = [];
    for (const quest of recorded) {
      for (const sha of quest.shas) {
        const lower = sha.toLowerCase();
        if (known.has(lower) || out.includes(lower)) continue;
        out.push(lower);
        if (out.length >= max) return out;
      }
    }
    return out;
  }

  /**
   * Keeps a pusher's answers (#Q5186): each of `checked` is in `head`'s
   * history when `ancestors` names it, and is not otherwise. Only what
   * {@link pending} would ask about is kept: `head` is a commit Lore keeps a
   * set for, the sha is recorded on one of the project's done quests and
   * missing from that set, and no answer is kept for the pair yet, GitHub's
   * or a pusher's. An answer is never overwritten. Answers the rows kept.
   */
  public async keep(
    projectId: number,
    head: string,
    checked: string[],
    ancestors: string[],
  ): Promise<number> {
    const headSha = head.toLowerCase();
    const set = (await this.sets.setsOf(projectId, [headSha])).get(headSha);
    if (!set) return 0;
    const asked = new Set(
      await this.pending(projectId, headSha, set.numbers, Infinity),
    );
    const yes = new Set(ancestors.map((sha) => sha.toLowerCase()));
    const shas = [
      ...new Set([...checked, ...ancestors].map((sha) => sha.toLowerCase())),
    ].filter((sha) => asked.has(sha));
    if (shas.length === 0) return 0;
    // One batched insert (#Q5783), never an upsert: a row colliding on
    // (projectId, headSha, commitSha) is skipped, so an answer that landed
    // meanwhile (GitHub's, or another push's) is the one kept.
    const rows = await this.rows
      .createMany(
        shas.map((sha) => ({
          id: crypto.randomUUID(),
          projectId,
          commitSha: sha,
          headSha,
          ancestor: yes.has(sha),
        })),
        { onConflictDoNothing: true },
      )
      .catch((error) => {
        this.log.info("A pusher's commit ancestries not kept", {
          projectId,
          error,
        });
        return [];
      });
    return rows.length;
  }

  /**
   * Asks GitHub about the pairs no row answers, and keeps every answer it
   * gives. Runs deferred, never on a read.
   */
  protected async ask(
    projectId: number,
    source: AncestrySource,
    missing: Array<[string, AncestryPair]>,
  ): Promise<void> {
    try {
      const answers = await this.lookups
        .lookup(
          source,
          missing.map(([, pair]) => pair),
        )
        .catch((error) => {
          this.log.warn("Commit ancestry lookup failed", { projectId, error });
          return missing.map(() => undefined);
        });
      const retryAt =
        this.dt.nowMillis() + CommitAncestryService.RETRY_AFTER_MS;
      await Promise.all(
        missing.map(async ([key, pair], i) => {
          const ancestor = answers[i];
          if (ancestor === undefined) {
            this.rememberUnanswered(key, retryAt);
            return;
          }
          this.unanswered.delete(key);
          await this.rows
            .upsert(
              {
                id: crypto.randomUUID(),
                projectId,
                commitSha: pair.sha,
                headSha: pair.head,
                ancestor,
              },
              {
                target: ["projectId", "headSha", "commitSha"],
                set: { ancestor },
              },
            )
            .catch((error) => {
              this.log.warn("Commit ancestry not kept", { projectId, error });
            });
        }),
      );
    } finally {
      for (const [key] of missing) this.asking.delete(key);
    }
  }
}
