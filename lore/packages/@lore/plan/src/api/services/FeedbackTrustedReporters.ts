import { ProjectSecurityService } from "@lore/core/api";
import { $inject } from "alepha";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";

import { feedbackTrustedReporters } from "../entities/feedbackTrustedReporters.ts";

/**
 * The project's trusted reporters (#Q4725), read at every outside submit and
 * written from the inbox and the Feedback settings tab.
 *
 * Listed in `LorePlanApi`'s services so the table is declared at boot: the
 * controller that writes it is created on its first request (pure
 * controllers), and a table declared only there would enter no migration.
 *
 * A project merge does not carry the rows over: the source project's rows
 * go with it, so a reporter is trusted again in the target by hand. Losing
 * a trust is the safe direction.
 */
export class FeedbackTrustedReporters {
  protected readonly log = $logger();
  protected readonly rows = $repository(feedbackTrustedReporters);
  protected readonly security = $inject(ProjectSecurityService);

  /**
   * The permission a member needs to give a trust, and to keep it standing.
   */
  public static readonly permission = "feedback:triage";

  /**
   * The row trusting `userId` in the project, if any: its `trustedBy` is the
   * member an item submitted now records as having trusted it. A row whose
   * giver no longer holds the right is removed here, and reads as none.
   */
  public async find(projectId: number, userId: string) {
    const row = await this.rows.findOne({
      where: { projectId: { eq: projectId }, userId: { eq: userId } },
    });
    if (!row) return undefined;
    return (await this.stands(row)) ? row : undefined;
  }

  /**
   * Every trusted reporter of the project, oldest trust first, the ones
   * whose giver lost the right removed on the way.
   */
  public async list(projectId: number) {
    const rows = await this.rows.findMany({
      where: { projectId: { eq: projectId } },
      orderBy: [{ column: "createdAt", direction: "asc" }],
    });
    const standing: typeof rows = [];
    const givers = new Map<string, Promise<boolean>>();
    for (const row of rows) {
      if (await this.stands(row, givers)) standing.push(row);
    }
    return standing;
  }

  /**
   * Which of these reporters their project trusts, as `projectId:userId`
   * keys: one read per 50 reporters for a whole page of items, the trusts
   * whose giver lost the right removed on the way.
   */
  public async trustedAmong(
    reporters: Array<{ projectId: number; userId: string }>,
  ): Promise<Set<string>> {
    const trusted = new Set<string>();
    const wanted = new Set(
      reporters.map((it) => `${it.projectId}:${it.userId}`),
    );
    const userIds = [...new Set(reporters.map((it) => it.userId))];
    const givers = new Map<string, Promise<boolean>>();
    for (let i = 0; i < userIds.length; i += 50) {
      const rows = await this.rows.findMany({
        where: { userId: { inArray: userIds.slice(i, i + 50) } },
      });
      for (const row of rows) {
        const key = `${row.projectId}:${row.userId}`;
        if (!wanted.has(key)) continue;
        if (await this.stands(row, givers)) trusted.add(key);
      }
    }
    return trusted;
  }

  /**
   * Whether the member who gave this trust still holds
   * {@link FeedbackTrustedReporters.permission} in its project. When they do
   * not, the row is deleted. `givers` memoises the answer per project and
   * member.
   */
  protected async stands(
    row: { id: number; projectId: number; trustedBy?: string | null },
    givers = new Map<string, Promise<boolean>>(),
  ): Promise<boolean> {
    const giver = row.trustedBy;
    let holds = false;
    if (giver) {
      const key = `${row.projectId}:${giver}`;
      let answer = givers.get(key);
      if (!answer) {
        answer = this.security.holds(
          row.projectId,
          giver,
          FeedbackTrustedReporters.permission,
        );
        givers.set(key, answer);
      }
      holds = await answer;
    }
    if (holds) return true;
    // `deleteMany`, not `deleteById`: two reads at once may both remove it.
    await this.rows.deleteMany({ id: { eq: row.id } });
    this.log.info(
      "Trusted reporter removed: the member who trusted them lost the right",
      { projectId: row.projectId, trustedBy: giver ?? null },
    );
    return false;
  }

  /**
   * Trusts `userId` in the project. Returns the row and whether this call
   * wrote it: a second trust of the same reporter changes nothing.
   */
  public async trust(projectId: number, userId: string, trustedBy: string) {
    const existing = await this.find(projectId, userId);
    if (existing) return { row: existing, created: false };
    try {
      const row = await this.rows.create({ projectId, userId, trustedBy });
      return { row, created: true };
    } catch (error) {
      // Two members trusting the same reporter at once: the unique index
      // refuses the second insert, and the first one's row is the answer.
      const won = await this.find(projectId, userId);
      if (won) return { row: won, created: false };
      throw error;
    }
  }

  /**
   * Withdraws the trust. Returns whether a row was there to delete. Items
   * already trusted stay trusted.
   */
  public async untrust(projectId: number, userId: string) {
    const existing = await this.find(projectId, userId);
    if (!existing) return false;
    await this.rows.deleteById(existing.id);
    return true;
  }
}
