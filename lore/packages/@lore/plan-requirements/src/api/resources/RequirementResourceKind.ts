import { ResourceRegistry, SearchTopRows } from "@lore/core/api";
import { $inject } from "alepha";
import { $repository } from "alepha/orm";

import { requirements } from "../entities/requirements.ts";

/**
 * The `requirement` resource (`#S`, #E153), registered by Plan's Requirements:
 * what makes `[[#S15]]` resolve in a quest, an epic or a folio, and what lets
 * the palette find a requirement by number or by statement.
 */
export class RequirementResourceKind {
  protected readonly resources = $inject(ResourceRegistry);
  protected readonly topRows = $inject(SearchTopRows);
  protected readonly requirements = $repository(requirements);

  constructor() {
    this.resources.register({
      kind: "requirement",
      letter: "S",
      order: 62,
      permission: "requirement:read",
      page: {
        name: "projectRequirements",
        // The Requirements tab with this requirement's detail pane open.
        params: () => ({}),
        query: (ref) => ({ requirement: String(ref.shortId) }),
      },
      resolveNumbers: async (projectId, numbers) => {
        const unique = this.resources.validNumbers(numbers);
        if (unique.length === 0) return new Map();
        const rows = await this.requirements.findMany({
          where: {
            projectId: { eq: projectId },
            number: { inArray: unique },
          },
          columns: ["id", "number"],
        });
        return new Map(rows.map((r) => [r.number, String(r.id)]));
      },
      describe: async (_projectId, ids) => {
        const numericIds = ids
          .map((id) => Number.parseInt(id, 10))
          .filter((n) => Number.isFinite(n));
        if (numericIds.length === 0) return [];
        const rows = await this.requirements.findMany({
          where: { id: { inArray: numericIds } },
          columns: ["id", "number", "statement"],
        });
        return rows.map((r) => ({
          id: String(r.id),
          shortId: r.number,
          title: r.statement,
        }));
      },
      search: {
        find: async ({ projectIds, raw, needle, number, limit }) => {
          const rows = await this.topRows.find(this.requirements, {
            projectIds,
            where:
              number === undefined
                ? { statement: { ilike: `%${raw}%` } }
                : {
                    or: [
                      { number: { eq: number } },
                      { statement: { ilike: `%${raw}%` } },
                    ],
                  },
            title: "statement",
            numberColumn: "number",
            number,
            needle,
            limit,
          });
          return rows.map((p) => ({
            projectId: p.projectId,
            kind: "requirement" as const,
            id: String(p.id),
            shortId: p.number,
            title: p.statement,
          }));
        },
      },
    });
  }
}
