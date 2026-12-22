import type { Infer } from "alepha";

import type { codeBlameSchema } from "../../../../../../api/schemas/codeBlameSchema.ts";
import type { codeQuestRefSchema } from "../../../../../../api/schemas/codeQuestRefSchema.ts";

export interface QuestShares {
  /**
   * The lines blamed.
   */
  total: number;
  /**
   * The most lines first.
   */
  quests: Array<{ quest: Infer<typeof codeQuestRefSchema>; lines: number }>;
}

/**
 * How many of a file's lines each quest wrote. A commit of two quests counts
 * for both.
 */
export const questShares = (
  blame: Infer<typeof codeBlameSchema> | undefined,
): QuestShares => {
  const commits = new Map(blame?.commits.map((it) => [it.sha, it]));
  const held = new Map<number, QuestShares["quests"][number]>();
  let total = 0;
  for (const range of blame?.ranges ?? []) {
    const lines = range.endLine - range.startLine + 1;
    total += lines;
    const quests = commits.get(range.commitSha ?? "")?.quests ?? [];
    for (const quest of quests) {
      const entry = held.get(quest.number) ?? { quest, lines: 0 };
      entry.lines += lines;
      held.set(quest.number, entry);
    }
  }
  return {
    total,
    quests: [...held.values()].sort((a, b) => b.lines - a.lines),
  };
};
