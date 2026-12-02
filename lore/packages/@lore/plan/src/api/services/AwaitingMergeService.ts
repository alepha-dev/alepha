import { BoundParameters, PullRequestStateService } from "@lore/core/api";
import { $inject } from "alepha";
import { $repository } from "alepha/orm";

import { epics } from "../entities/epics.ts";
import type { PullRequest } from "../schemas/pullRequestSchema.ts";

/**
 * "Awaiting merge" (#Q4691): a completed quest or epic whose pull request
 * is still open or a draft on GitHub. An epic completes when its last quest
 * does, which says its work is done, not that it shipped: until the pull
 * request merges, the lists, the board and the epic page say so.
 *
 * A display state, derived on read from the `pull_requests` rows Lore keeps
 * from GitHub's webhooks, never stored: a merge delivery turns it back to
 * plain completed with nothing to write, and a pull request closed unmerged
 * stops it too (its chip says closed). A quest reads its own pull requests,
 * or its epic's when it records none, as its rail shows them.
 */
export class AwaitingMergeService {
  protected readonly states = $inject(PullRequestStateService);
  protected readonly epics = $repository(epics);
  protected readonly bound = $inject(BoundParameters);

  /**
   * The ids of the completed quests that await a merge, in one read of
   * their epics and one of the pull requests.
   */
  async quests(
    projectId: number,
    rows: ReadonlyArray<{
      id: number;
      completedAt?: string | null;
      epicId?: number | null;
      pullRequests?: PullRequest[] | null;
    }>,
  ): Promise<Set<number>> {
    const done = rows.filter((it) => it.completedAt);
    if (done.length === 0) return new Set();
    const epicIds = [
      ...new Set(done.flatMap((it) => (it.epicId ? [it.epicId] : []))),
    ];
    // Batched under D1's 100 bound parameters.
    const epicRows = await this.bound.collect(epicIds, (batch) =>
      this.epics.findMany({ where: { id: { inArray: batch } } }),
    );
    const epicUrls = new Map(
      epicRows.map((it) => [
        it.id,
        (it.pullRequests ?? []).map((pr) => pr.url),
      ]),
    );
    // Its own pull requests when it records any, else its epic's: the one
    // it shipped through, as its rail shows it.
    const urlsOf = (it: (typeof done)[number]) =>
      it.pullRequests?.length
        ? it.pullRequests.map((pr) => pr.url)
        : it.epicId
          ? (epicUrls.get(it.epicId) ?? [])
          : [];
    const open = await this.states.openOf(projectId, done.flatMap(urlsOf));
    return new Set(
      done
        .filter((it) => urlsOf(it).some((url) => open.has(url)))
        .map((it) => it.id),
    );
  }

  /**
   * The ids of the completed epics that await a merge.
   */
  async epicsOf(
    projectId: number,
    rows: ReadonlyArray<{
      id: number;
      status: string;
      pullRequests?: PullRequest[] | null;
    }>,
  ): Promise<Set<number>> {
    const done = rows.filter((it) => it.status === "completed");
    if (done.length === 0) return new Set();
    const open = await this.states.openOf(
      projectId,
      done.flatMap((it) => (it.pullRequests ?? []).map((pr) => pr.url)),
    );
    return new Set(
      done
        .filter((it) => (it.pullRequests ?? []).some((pr) => open.has(pr.url)))
        .map((it) => it.id),
    );
  }
}
