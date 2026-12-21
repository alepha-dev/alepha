import {
  type GitPushGuardInput,
  GitPushGuardRegistry,
  parseQuestFlowBranch,
} from "@lore/core/api";
import { formatReference } from "@lore/core/schemas";
import { $inject } from "alepha";
import { $repository } from "alepha/orm";

import { epics } from "../entities/epics.ts";
import { quests } from "../entities/quests.ts";
import { QuestResourceMapper } from "./QuestResourceMapper.ts";

/**
 * Quest Flow push guard (#E241, #Q5713): enforces 1:1 branch ownership on
 * Lore Git repositories for `q/<id>` (loose quest) and `e/<n>` (epic)
 * branches.
 *
 * - Branch deletions (`newId === 000...`) are always allowed so Lander and
 *   members can clean up merged branches.
 * - Pushing to `q/<id>` requires Loose Quest `#Q<id>` to exist and be
 *   `in_progress` (if it belongs to an epic, instructs pushing to `e/<n>`).
 * - Pushing to `e/<n>` requires Epic `#E<n>` to exist and be `in_progress`.
 * - Branches are frozen while their owner is `review` or `landing`.
 * - A run's `b/<job>` (#Q5816) is not guarded: it holds several quests.
 */
export class PlanGitPushGuard {
  protected static readonly ZERO_SHA = "0".repeat(40);

  protected readonly registry = $inject(GitPushGuardRegistry);
  protected readonly quests = $repository(quests);
  protected readonly epics = $repository(epics);
  protected readonly mapper = $inject(QuestResourceMapper);

  constructor() {
    this.registry.register((input) => this.check(input));
  }

  public async check(input: GitPushGuardInput): Promise<string | undefined> {
    for (const command of input.commands) {
      if (command.newId === PlanGitPushGuard.ZERO_SHA) continue;
      const target = parseQuestFlowBranch(command.ref);
      if (!target) continue;
      // A run's `b/<job>` (#Q5816) belongs to no one quest or epic: its
      // quests record it, and it is not guarded, like any other branch.
      if (target.kind === "batch") continue;

      if (target.kind === "quest") {
        const quest = await this.quests.findOne({
          where: {
            projectId: { eq: input.projectId },
            shortId: { eq: target.number },
          },
        });
        const ref = formatReference("quest", target.number);
        if (!quest) {
          return `Branch ${target.branch} has no matching quest ${ref} in this project.`;
        }
        if (quest.epicId != null) {
          const epic = await this.epics.findOne({
            where: { id: { eq: quest.epicId } },
          });
          if (epic) {
            return `Quest ${ref} belongs to Epic ${formatReference("epic", epic.number)}: push to branch e/${epic.number} instead.`;
          }
        }
        const status = this.mapper.questStatus(quest);
        if (status === "review" || status === "landing") {
          return `Branch ${target.branch} is frozen while ${ref} is ${status}.`;
        }
        if (status !== "in_progress") {
          return `Cannot push to ${target.branch}: ${ref} is ${status}, expected in_progress.`;
        }
      } else if (target.kind === "epic") {
        const epic = await this.epics.findOne({
          where: {
            projectId: { eq: input.projectId },
            number: { eq: target.number },
          },
        });
        const ref = formatReference("epic", target.number);
        if (!epic) {
          return `Branch ${target.branch} has no matching epic ${ref} in this project.`;
        }
        if (epic.status === "review" || epic.status === "landing") {
          return `Branch ${target.branch} is frozen while ${ref} is ${epic.status}.`;
        }
        if (epic.status !== "in_progress") {
          return `Cannot push to ${target.branch}: ${ref} is ${epic.status}, expected in_progress.`;
        }
      }
    }
    return undefined;
  }
}
