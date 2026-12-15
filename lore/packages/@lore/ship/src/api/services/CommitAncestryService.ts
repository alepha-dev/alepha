import {
  BoundParameters,
  GitHubClient,
  ProjectRepositoryService,
} from "@lore/core/api";
import type { ProjectRepository } from "@lore/core/schemas";
import { $inject } from "alepha";
import { BackgroundTaskProvider } from "alepha/background";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";

import { commitAncestries } from "../entities/commitAncestries.ts";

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

  protected readonly log = $logger();
  protected readonly rows = $repository(commitAncestries);
  protected readonly bound = $inject(BoundParameters);
  protected readonly lookups = $inject(CommitAncestryLookup);
  protected readonly background = $inject(BackgroundTaskProvider);
  protected readonly dt = $inject(DateTimeProvider);

  /**
   * Keys being asked now, by a background lookup not yet done.
   */
  protected readonly asking = new Set<string>();

  /**
   * Keys GitHub could not answer, to the instant they may be asked again.
   */
  protected readonly unanswered = new Map<string, number>();

  /**
   * Where the project's ancestry is asked, or `undefined`: a project with no
   * connected repository has none beyond its stored sets.
   */
  public async source(projectId: number): Promise<AncestrySource | undefined> {
    return await this.lookups.source(projectId);
  }

  public static key(pair: AncestryPair): string {
    return `${pair.head.toLowerCase()}:${pair.sha.toLowerCase()}`;
  }

  /**
   * The keys ({@link key}) of the pairs whose sha is in its head's history.
   */
  public async ancestors(
    projectId: number,
    source: AncestrySource,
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
    const known = await this.bound.collect(heads, (batch) =>
      this.rows.findMany({
        where: {
          projectId: { eq: projectId },
          headSha: { inArray: batch },
        },
        columns: ["commitSha", "headSha", "ancestor"],
      }),
    );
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
            this.unanswered.set(key, retryAt);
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
