import {
  type CodeBranchOwner,
  type CodeContextQuest,
  CodeContextRegistry,
  type CodeContextRelease,
} from "@lore/core/api";
import { parseQuestFlowBranch } from "@lore/core/schemas";
import { $inject } from "alepha";
import { $repository } from "alepha/orm";

import { epics } from "../entities/epics.ts";
import { type Quest, quests } from "../entities/quests.ts";
import { releases } from "../entities/releases.ts";
import { EpicProgressService } from "./EpicProgressService.ts";
import { QuestResourceMapper } from "./QuestResourceMapper.ts";

/**
 * Plan's half of the Code pages' context (#E257): the quests a commit
 * serves, who owns a branch, and the project's releases. Listed, since
 * nothing injects it.
 */
export class PlanCodeContext {
  protected readonly registry = $inject(CodeContextRegistry);
  protected readonly progress = $inject(EpicProgressService);
  protected readonly mapper = $inject(QuestResourceMapper);
  protected readonly quests = $repository(quests);
  protected readonly epics = $repository(epics);
  protected readonly releases = $repository(releases);

  constructor() {
    this.registry.register({
      quests: (projectId, numbers) => this.questsOf(projectId, numbers),
      branches: (projectId, names) => this.ownersOf(projectId, names),
      releases: (projectId) => this.releasesOf(projectId),
    });
  }

  protected async questsOf(
    projectId: number,
    numbers: number[],
  ): Promise<CodeContextQuest[]> {
    const rows = await this.quests.findMany({
      where: {
        projectId: { eq: projectId },
        shortId: { inArray: numbers.slice(0, 50) },
      },
    });
    const releaseIds = [
      ...new Set(rows.flatMap((it) => (it.releaseId ? [it.releaseId] : []))),
    ];
    const byId = new Map(
      (releaseIds.length
        ? await this.releases.findMany({
            where: { id: { inArray: releaseIds } },
          })
        : []
      ).map((it) => [it.id, it]),
    );
    return rows
      .sort((a, b) => a.shortId - b.shortId)
      .map((row) => {
        const release = row.releaseId ? byId.get(row.releaseId) : undefined;
        return {
          number: row.shortId,
          title: row.title,
          status: this.mapper.questStatus(row),
          objectives: row.objectives.map((it) => ({
            title: it.title,
            state: it.completed ? "done" : it.waivedAt ? "waived" : "open",
          })),
          commits: (row.commits ?? []).map((it) => it.sha.toLowerCase()),
          ...(release?.tag
            ? {
                release: {
                  tag: release.tag,
                  released: Boolean(release.releasedAt),
                },
              }
            : {}),
        };
      });
  }

  /**
   * A branch's owner: the quest or the epic its Quest Flow name gives, else
   * the quests recorded on it, one of them read as a quest's branch and
   * several as a run's.
   */
  protected async ownersOf(
    projectId: number,
    names: string[],
  ): Promise<Array<CodeBranchOwner & { branch: string }>> {
    const targets = names.map((branch) => ({
      branch,
      target: parseQuestFlowBranch(branch),
    }));
    const questNumbers = targets.flatMap(({ target }) =>
      target?.kind === "quest" ? [target.number] : [],
    );
    const epicNumbers = targets.flatMap(({ target }) =>
      target?.kind === "epic" ? [target.number] : [],
    );
    const others = targets.flatMap(({ branch, target }) =>
      !target || target.kind === "batch" ? [branch] : [],
    );
    const columns = [
      "shortId",
      "title",
      "branch",
      "acceptedAt",
      "completedAt",
      "landingAt",
      "reviewAt",
      "shelvedAt",
      "heldAt",
      "draftAt",
    ] as const;
    const [byNumber, byBranch, epicRows] = await Promise.all([
      questNumbers.length
        ? this.quests.findMany({
            where: {
              projectId: { eq: projectId },
              shortId: { inArray: questNumbers },
            },
            columns: [...columns],
          })
        : [],
      others.length
        ? this.quests.findMany({
            where: {
              projectId: { eq: projectId },
              branch: { inArray: others },
            },
            columns: [...columns],
          })
        : [],
      epicNumbers.length
        ? this.epics.findMany({
            where: {
              projectId: { eq: projectId },
              number: { inArray: epicNumbers },
            },
            columns: ["id", "number", "title", "status"],
          })
        : [],
    ]);
    const progress = await this.progress.computeProgressOf(
      epicRows.map((it) => it.id),
    );
    return targets.flatMap(({ branch, target }) => {
      if (target?.kind === "epic") {
        const epic = epicRows.find((it) => it.number === target.number);
        if (!epic) return [];
        const count = progress.get(epic.id);
        return [
          {
            branch,
            kind: "epic" as const,
            number: epic.number,
            title: epic.title,
            status: epic.status,
            done: epic.status === "completed",
            ...(count
              ? {
                  progress: {
                    done: count.completed,
                    total: count.total - count.shelved,
                  },
                }
              : {}),
          },
        ];
      }
      const rows =
        target?.kind === "quest"
          ? byNumber.filter((it) => it.shortId === target.number)
          : byBranch.filter((it) => it.branch === branch);
      const [first] = rows;
      if (!first) return [];
      if (rows.length === 1) {
        return [{ branch, ...this.questOwner(first) }];
      }
      const done = rows.filter((it) => this.isDone(it)).length;
      return [
        {
          branch,
          kind: "run" as const,
          title: rows.map((it) => it.title).join(", "),
          status: done === rows.length ? "completed" : "in_progress",
          done: done === rows.length,
          progress: { done, total: rows.length },
        },
      ];
    });
  }

  protected questOwner(row: OwnerRow): CodeBranchOwner {
    return {
      kind: "quest",
      number: row.shortId,
      title: row.title,
      status: this.mapper.questStatus(row),
      done: this.isDone(row),
    };
  }

  protected isDone(row: OwnerRow): boolean {
    const status = this.mapper.questStatus(row);
    return status === "completed" || status === "shelved";
  }

  protected async releasesOf(projectId: number): Promise<CodeContextRelease[]> {
    const rows = await this.releases.findMany({
      where: { projectId: { eq: projectId } },
      columns: ["tag", "title", "releasedAt"],
    });
    return rows.flatMap((it) =>
      it.tag
        ? [{ tag: it.tag, title: it.title, released: Boolean(it.releasedAt) }]
        : [],
    );
  }
}

type OwnerRow = Pick<
  Quest,
  | "shortId"
  | "title"
  | "acceptedAt"
  | "completedAt"
  | "landingAt"
  | "reviewAt"
  | "shelvedAt"
  | "heldAt"
  | "draftAt"
>;
