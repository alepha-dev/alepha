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
  protected readonly rows = $repository(feedbackTrustedReporters);

  /**
   * The row trusting `userId` in the project, if any: its `trustedBy` is the
   * member an item submitted now records as having trusted it.
   */
  public async find(projectId: number, userId: string) {
    return this.rows.findOne({
      where: { projectId: { eq: projectId }, userId: { eq: userId } },
    });
  }

  /**
   * Every trusted reporter of the project, oldest trust first.
   */
  public async list(projectId: number) {
    return this.rows.findMany({
      where: { projectId: { eq: projectId } },
      orderBy: [{ column: "createdAt", direction: "asc" }],
    });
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
