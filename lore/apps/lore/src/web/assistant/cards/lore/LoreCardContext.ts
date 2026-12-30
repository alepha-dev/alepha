import type { LiveQuest } from "@lore/plan/web";

/**
 * What the Lore cards of one conversation share.
 */
export interface LoreCardContext {
  projectId: number;
  projectSlug: string;
  /**
   * The quest as it is now, when the reader may read it: absent for a quest
   * of another project.
   */
  questOf: (number: number | undefined) => LiveQuest | undefined;
  /**
   * The title of an item whose call did not carry it.
   */
  titleOf: (
    entity: "quest" | "folio" | "epic",
    number: number | undefined,
  ) => string | undefined;
  /**
   * Reads the quests again, after the reader changed one here.
   */
  refresh: () => void;
}
