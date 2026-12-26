import { formatReference } from "@lore/core/schemas";
import { $repository } from "alepha/orm";
import { BadRequestError } from "alepha/server";

import { type Epic, epics } from "../entities/epics.ts";
import type { Quest } from "../entities/quests.ts";
import { type Release, releases } from "../entities/releases.ts";
import type { QuestReleaseWait } from "../schemas/questReleaseWaitSchema.ts";

/**
 * What `releases.dependsOn` holds back (#Q6321): no quest of a release starts
 * while the release it depends on is not published.
 *
 * - **Done means published** (`releasedAt`), never "every quest completed":
 *   the owner's decision.
 * - Only the direct predecessor is read.
 * - A quest's own release wins over its epic's; one that names none follows
 *   its epic's.
 * - It gates the start alone. Work in progress when the link is set goes on,
 *   and assigning, holding, shelving or editing a quest is never refused.
 *   Completing needs no check of its own: `completeQuest` takes only a quest
 *   somebody accepted.
 */
export class ReleaseGateService {
  protected readonly releases = $repository(releases);
  protected readonly epics = $repository(epics);

  /**
   * The project's open releases held back by an unpublished predecessor, by
   * release id. One query over the open releases: a predecessor missing from
   * them is published, and holds nothing back.
   */
  public async blockedReleases(
    projectId: number,
  ): Promise<Map<number, QuestReleaseWait>> {
    return (await this.startGates(projectId)).blocked;
  }

  /**
   * {@link blockedReleases} with the project's draft releases (#Q6382), by
   * id, from the same query: everything about a release that refuses a start.
   */
  public async startGates(projectId: number): Promise<{
    blocked: Map<number, QuestReleaseWait>;
    drafts: Map<number, Pick<Release, "id" | "number" | "tag">>;
  }> {
    const open = await this.releases.findMany({
      where: { projectId: { eq: projectId }, releasedAt: { isNull: true } },
      columns: ["id", "number", "tag", "dependsOn", "draftAt"],
    });
    const byId = new Map(open.map((release) => [release.id, release]));
    const blocked = new Map<number, QuestReleaseWait>();
    for (const release of open) {
      const predecessor =
        release.dependsOn != null ? byId.get(release.dependsOn) : undefined;
      if (!predecessor) continue;
      blocked.set(release.id, {
        release: this.nameOf(release),
        predecessor: this.nameOf(predecessor),
      });
    }
    const drafts = new Map(
      open.filter((it) => it.draftAt).map((it) => [it.id, it]),
    );
    return { blocked, drafts };
  }

  /**
   * What a quest waits for, from {@link blockedReleases} and the epic it is
   * in.
   */
  public waitOf(
    quest: Pick<Quest, "releaseId">,
    epic: Pick<Epic, "releaseId"> | undefined,
    blocked: Map<number, QuestReleaseWait>,
  ): QuestReleaseWait | undefined {
    const releaseId = quest.releaseId ?? epic?.releaseId;
    return releaseId != null ? blocked.get(releaseId) : undefined;
  }

  /**
   * {@link waitOf} for many quests of one project, as a lookup. Nothing is
   * read when none names a release or an epic, and the epics are read only
   * when a release is held back, which is rare.
   */
  public async waitsOf(
    projectId: number,
    rows: ReadonlyArray<Pick<Quest, "releaseId" | "epicId">>,
  ): Promise<
    (quest: Pick<Quest, "releaseId" | "epicId">) => QuestReleaseWait | undefined
  > {
    if (rows.every((it) => it.releaseId == null && it.epicId == null)) {
      return () => undefined;
    }
    const blocked = await this.blockedReleases(projectId);
    if (blocked.size === 0) return () => undefined;

    const epicIds = new Set<number>();
    for (const quest of rows) {
      if (quest.releaseId == null && quest.epicId != null) {
        epicIds.add(quest.epicId);
      }
    }
    const byId = new Map(
      epicIds.size > 0
        ? (
            await this.epics.findMany({
              where: { id: { inArray: [...epicIds] } },
              columns: ["id", "releaseId"],
            })
          ).map((epic) => [epic.id, epic])
        : [],
    );
    return (quest) =>
      this.waitOf(
        quest,
        quest.epicId != null ? byId.get(quest.epicId) : undefined,
        blocked,
      );
  }

  /**
   * Refuse to accept a quest that waits for a release.
   */
  public assertStartable(
    quest: Pick<Quest, "shortId" | "releaseId">,
    epic: Pick<Epic, "releaseId"> | undefined,
    blocked: Map<number, QuestReleaseWait>,
  ): void {
    const wait = this.waitOf(quest, epic, blocked);
    if (!wait) return;
    throw new BadRequestError(
      `Cannot accept quest ${formatReference("quest", quest.shortId)}: ${this.sentence(wait)}.`,
    );
  }

  /**
   * Why, in the words every refusal uses.
   */
  public sentence(wait: QuestReleaseWait): string {
    return `release ${wait.release} depends on ${wait.predecessor}, which is not published`;
  }

  protected nameOf(release: Pick<Release, "tag" | "number">): string {
    return release.tag ?? formatReference("release", release.number);
  }
}
