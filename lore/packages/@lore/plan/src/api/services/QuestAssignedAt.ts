/**
 * Since when a quest nobody started has been its assignee's, waiting
 * (#E196): the last history row that left it theirs and not started. That
 * is an `assigned` row naming them, their own take of it (a self-accept
 * writes `assigned` with no target), or a `stopped` row (a hand-back that
 * kept them, a dated hold lifting). `undefined` on a started quest, on one
 * nobody holds, and on a row from before assigns were recorded apart.
 *
 * One reader for the MCP rows (`quest_list`, `quest_get`) and the reports'
 * "assigned, not started" wait, so both count the wait from the same row.
 */
export class QuestAssignedAt {
  of(quest: {
    acceptedBy?: string | null;
    acceptedAt?: string | null;
    history?: Array<{
      at: string;
      by?: string;
      action: string;
      targetUserId?: string;
    }>;
  }): string | undefined {
    const assignee = quest.acceptedBy;
    if (!assignee || quest.acceptedAt) return undefined;
    const rows = quest.history ?? [];
    for (let i = rows.length - 1; i >= 0; i--) {
      const row = rows[i];
      if (row.action === "stopped") return row.at;
      if (row.action !== "assigned") continue;
      if (row.targetUserId === assignee) return row.at;
      if (!row.targetUserId && row.by === assignee) return row.at;
    }
    return undefined;
  }
}
