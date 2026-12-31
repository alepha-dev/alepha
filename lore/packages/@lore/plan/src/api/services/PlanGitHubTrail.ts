import { ForgePushWebhookService, type PushChange } from "@lore/core/api";
import type { CodeProvider } from "@lore/core/schemas";
import { $hook, $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $repository } from "alepha/orm";

import { type Quest, quests } from "../entities/quests.ts";
import { PlanCommitReferences } from "./PlanCommitReferences.ts";
import { QuestCommitTrail } from "./QuestCommitTrail.ts";
import { QuestCommitTrailWriter } from "./QuestCommitTrailWriter.ts";
import { QuestLandingService } from "./QuestLandingService.ts";

/**
 * Commits attach themselves to the quests they name (#Q4367, epic #E177).
 *
 * A push to the default branch, on GitHub, GitLab or Lore Git, attaches each
 * commit naming `#Q<n>` to that quest's commit trail, with the dedupe of
 * `quest_commit_add`, and hands those quests to `QuestLandingService`, which
 * clears `landingAt` on those the push landed (Quest Flow, #E246). Lore no longer attaches pull
 * requests: the `pullRequests` a quest or epic holds are read-only history.
 */
export class PlanGitHubTrail {
  /**
   * `#Q12`, never `#12`; not inside a longer word (`#E3` is matched and
   * skipped).
   */
  public static readonly REFERENCE = /(?<![\w#])#([QE])(\d{1,7})\b/g;

  protected readonly pushes = $inject(ForgePushWebhookService);
  protected readonly quests = $repository(quests);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly commitTrail = $inject(QuestCommitTrail);
  protected readonly trails = $inject(QuestCommitTrailWriter);
  protected readonly landing = $inject(QuestLandingService);

  protected readonly onStart = $hook({
    on: "start",
    handler: () => {
      this.pushes.onPush((change) => this.push(change));
    },
  });

  protected async push(change: PushChange): Promise<void> {
    if (change.ref !== `refs/heads/${change.connection.defaultBranch}`) return;
    const byQuest = new Map<number, Array<{ sha: string; message: string }>>();
    for (const commit of change.commits) {
      // Every quest it names kept in the stored subject (#Q5159).
      const subject = PlanCommitReferences.subjectOf(commit.message);
      for (const match of commit.message.matchAll(PlanGitHubTrail.REFERENCE)) {
        if (match[1] !== "Q") continue;
        const shortId = Number(match[2]);
        const list = byQuest.get(shortId) ?? [];
        list.push({ sha: commit.sha.toLowerCase(), message: subject });
        byQuest.set(shortId, list);
      }
    }
    if (byQuest.size === 0) return;
    const rows = await this.quests.findMany({
      where: {
        projectId: { eq: change.connection.projectId },
        shortId: { inArray: [...byQuest.keys()].slice(0, 100) },
      },
    });
    const at = this.dateTime.nowISOString();
    const repo = change.connection.fullPath;
    const trails = new Map<number, NonNullable<Quest["commits"]>>();
    for (const quest of rows) {
      const commits = this.appendCommits(
        quest,
        byQuest.get(quest.shortId) ?? [],
        repo,
        at,
        change.connection.codeProvider,
      );
      if (commits) trails.set(quest.id, commits);
    }
    await this.trails.save(trails);
    // Quest Flow on GitHub/GitLab (#E244, #Q5750): commits naming `#Q<n>`
    // reaching the default branch clear `landingAt` and complete their epics,
    // unless they only mention the quest (#Q6468).
    // The forge does not say which job pushed: the running one is asked.
    await this.landing.onCommitsLanded(
      change.connection.projectId,
      [...byQuest.keys()],
      { by: "running", commits: change.commits },
    );
  }

  /**
   * The quest's trail with these commits, deduped on the commit as
   * `quest_commit_add` does (a short sha and a full one are one, #Q4876);
   * undefined when nothing changed.
   */
  protected appendCommits(
    quest: Quest,
    incoming: Array<{ sha: string; message: string }>,
    repo: string,
    at: string,
    source: CodeProvider = "github",
  ): Quest["commits"] | undefined {
    const { trail, changed } = this.commitTrail.merge(
      quest.commits,
      incoming,
      (commit) => ({
        sha: commit.sha,
        ...(commit.message ? { message: commit.message } : {}),
        repo,
        at,
        source,
      }),
    );
    return changed ? trail : undefined;
  }
}
