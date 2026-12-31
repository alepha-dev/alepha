import { ResourceRegistry } from "@lore/core/api";
import { $inject } from "alepha";
import { $repository } from "alepha/orm";

import { feedback } from "../entities/feedback.ts";

/**
 * The `feedback` resource (`#P`, the letter it had as Petitions), registered
 * by Work, where support lives.
 */
export class FeedbackResourceKind {
  protected readonly resources = $inject(ResourceRegistry);
  protected readonly feedback = $repository(feedback);

  constructor() {
    this.resources.register({
      kind: "feedback",
      letter: "P",
      order: 60,
      permission: "feedback:read",
      page: {
        name: "projectFeedback",
        params: () => ({}),
        query: (ref) => ({ feedback: String(ref.shortId) }),
      },
      resolveNumbers: async (projectId, numbers) => {
        const unique = this.resources.validNumbers(numbers);
        if (unique.length === 0) return new Map();
        const rows = await this.feedback.findMany({
          where: {
            projectId: { eq: projectId },
            shortId: { inArray: unique },
          },
          columns: ["id", "shortId"],
        });
        return new Map(rows.map((r) => [r.shortId, String(r.id)]));
      },
      describe: async (_projectId, ids) => {
        const numericIds = ids
          .map((id) => Number.parseInt(id, 10))
          .filter((n) => Number.isFinite(n));
        if (numericIds.length === 0) return [];
        const rows = await this.feedback.findMany({
          where: { id: { inArray: numericIds } },
          columns: ["id", "shortId", "title"],
        });
        return rows.map((r) => ({
          id: String(r.id),
          shortId: r.shortId,
          title: r.title,
        }));
      },
      search: {
        numberOnly: true,
        find: async ({ projectIds, number }) => {
          if (number === undefined) return [];
          const rows = await this.feedback.findMany({
            where: {
              projectId: { inArray: [...projectIds] },
              shortId: { eq: number },
            },
          });
          return rows.map((f) => ({
            projectId: f.projectId,
            kind: "feedback" as const,
            id: String(f.id),
            shortId: f.shortId,
            title: f.title,
          }));
        },
      },
    });
  }
}
