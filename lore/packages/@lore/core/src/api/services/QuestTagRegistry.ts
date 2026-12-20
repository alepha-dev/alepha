import { AlephaError } from "alepha";

/**
 * Adds or removes a tag on a quest from outside Plan (#E245, #Q5764): a job
 * that asks a member tags its quest `needs-answer` while the question waits,
 * and the answer removes it, without `@lore/chat` importing `@lore/plan`.
 *
 * Plan registers the writer at boot (`PlanQuestTags`). Without Plan, the
 * call does nothing.
 */
export class QuestTagRegistry {
  protected writer?: QuestTagWriter;

  public registerWriter(writer: QuestTagWriter): void {
    if (this.writer) {
      throw new AlephaError("A quest tag writer is already registered");
    }
    this.writer = writer;
  }

  /**
   * Whether the quest's tags changed: `false` when it already had (or
   * lacked) the tag, or without Plan.
   */
  public async set(
    projectId: number,
    questNumber: number,
    tag: string,
    on: boolean,
  ): Promise<boolean> {
    return (await this.writer?.(projectId, questNumber, tag, on)) ?? false;
  }
}

export type QuestTagWriter = (
  projectId: number,
  questNumber: number,
  tag: string,
  on: boolean,
) => Promise<boolean>;
