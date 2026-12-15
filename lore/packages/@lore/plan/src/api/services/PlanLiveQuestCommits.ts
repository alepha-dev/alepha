import { LiveQuestRegistry, type RecordedQuestCommits } from "@lore/core/api";
import { $inject } from "alepha";
import { $repository } from "alepha/orm";

import { quests } from "../entities/quests.ts";

/**
 * Plan's half of live quests (#E154): the commits recorded on each quest, for
 * Ship to match against the shas a push walked and to count what a deployed
 * copy is behind. Registered on the core registry, so Ship never reads a quest
 * row itself.
 */
export class PlanLiveQuestCommits {
  protected readonly registry = $inject(LiveQuestRegistry);
  protected readonly quests = $repository(quests);

  constructor() {
    this.registry.registerCommits((projectId) => this.recorded(projectId));
  }

  /**
   * Every quest of the project with at least one recorded commit. Narrow
   * columns: a project holds thousands of quests and this runs on every push.
   */
  protected async recorded(projectId: number): Promise<RecordedQuestCommits[]> {
    const rows = await this.quests.findMany({
      where: {
        projectId: { eq: projectId },
        commits: { isNotNull: true },
      },
      columns: ["shortId", "commits", "completedAt", "landingAt"],
    });
    return rows.flatMap((row) => {
      const commits = (row.commits ?? []).filter(
        (commit) => commit.sha.length >= 7,
      );
      if (commits.length === 0) {
        return [];
      }
      const linkedShas: string[] = [];
      const linkedTo = new Set<number>();
      for (const commit of commits) {
        const named = this.named(commit.message);
        if (named.has(row.shortId)) {
          continue;
        }
        linkedShas.push(commit.sha.toLowerCase());
        // One quest named, or none of them: a message naming several (a fix
        // that cites an older quest) says nothing about which one it is.
        if (named.size === 1) {
          linkedTo.add([...named][0] as number);
        }
      }
      return [
        {
          number: row.shortId,
          shas: commits.map((commit) => commit.sha.toLowerCase()),
          completed: row.completedAt != null,
          ...(row.completedAt ? { completedAt: row.completedAt } : {}),
          ...(row.completedAt && row.landingAt ? { landing: true } : {}),
          ...(linkedShas.length > 0 ? { linkedShas } : {}),
          ...(linkedTo.size > 0 ? { linkedTo: [...linkedTo] } : {}),
        },
      ];
    });
  }

  /**
   * The quests a commit message names, `#Q<n>`.
   */
  protected named(message: string | undefined): Set<number> {
    const named = new Set<number>();
    for (const match of (message ?? "").matchAll(/#Q(\d+)\b/g)) {
      named.add(Number(match[1]));
    }
    return named;
  }
}
