import { ResourceRegistry, SearchTopRows } from "@lore/core/api";
import { $inject } from "alepha";
import { $repository } from "alepha/orm";

import { useCases } from "../entities/useCases.ts";

/**
 * The `usecase` resource (`#U`, #E153), registered by Plan's Requirements:
 * what makes `[[#U7]]` resolve in a quest, an epic or a folio, and what lets
 * the palette find a use case by number or by title.
 */
export class UseCaseResourceKind {
  protected readonly resources = $inject(ResourceRegistry);
  protected readonly topRows = $inject(SearchTopRows);
  protected readonly useCases = $repository(useCases);

  constructor() {
    this.resources.register({
      kind: "usecase",
      letter: "U",
      order: 61,
      permission: "usecase:read",
      page: {
        name: "projectUseCase",
        params: (ref) => ({ useCaseNumber: ref.shortId }),
      },
      resolveNumbers: async (projectId, numbers) => {
        const unique = this.resources.validNumbers(numbers);
        if (unique.length === 0) return new Map();
        const rows = await this.useCases.findMany({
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
        const rows = await this.useCases.findMany({
          where: { id: { inArray: numericIds } },
          columns: ["id", "number", "title", "status"],
        });
        return rows.map((r) => ({
          id: String(r.id),
          shortId: r.number,
          title: r.title,
          status: r.status,
        }));
      },
      search: {
        find: async ({ projectIds, raw, needle, number, limit }) => {
          const rows = await this.topRows.find(this.useCases, {
            projectIds,
            where:
              number === undefined
                ? { title: { ilike: `%${raw}%` } }
                : {
                    or: [
                      { number: { eq: number } },
                      { title: { ilike: `%${raw}%` } },
                    ],
                  },
            title: "title",
            numberColumn: "number",
            number,
            needle,
            limit,
          });
          return rows.map((p) => ({
            projectId: p.projectId,
            kind: "usecase" as const,
            id: String(p.id),
            shortId: p.number,
            title: p.title,
          }));
        },
      },
    });
  }
}
