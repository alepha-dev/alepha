import { ResourceRegistry, SearchTopRows } from "@lore/core/api";
import { $inject } from "alepha";
import { $repository } from "alepha/orm";

import { personas } from "../entities/personas.ts";

/**
 * The `persona` resource (`#A`, #E153), registered by Plan's Requirements:
 * what makes `[[#A2]]` resolve in a quest, an epic or a folio, and what lets
 * the palette find a persona by number or by name.
 */
export class PersonaResourceKind {
  protected readonly resources = $inject(ResourceRegistry);
  protected readonly topRows = $inject(SearchTopRows);
  protected readonly personas = $repository(personas);

  constructor() {
    this.resources.register({
      kind: "persona",
      letter: "A",
      order: 60,
      permission: "persona:read",
      page: {
        name: "projectPersona",
        params: (ref) => ({ personaNumber: ref.shortId }),
      },
      resolveNumbers: async (projectId, numbers) => {
        const unique = this.resources.validNumbers(numbers);
        if (unique.length === 0) return new Map();
        const rows = await this.personas.findMany({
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
        const rows = await this.personas.findMany({
          where: { id: { inArray: numericIds } },
          columns: ["id", "number", "name"],
        });
        return rows.map((r) => ({
          id: String(r.id),
          shortId: r.number,
          title: r.name,
        }));
      },
      search: {
        find: async ({ projectIds, raw, needle, number, limit }) => {
          const rows = await this.topRows.find(this.personas, {
            projectIds,
            where:
              number === undefined
                ? { name: { ilike: `%${raw}%` } }
                : {
                    or: [
                      { number: { eq: number } },
                      { name: { ilike: `%${raw}%` } },
                    ],
                  },
            title: "name",
            numberColumn: "number",
            number,
            needle,
            limit,
          });
          return rows.map((p) => ({
            projectId: p.projectId,
            kind: "persona" as const,
            id: String(p.id),
            shortId: p.number,
            title: p.name,
          }));
        },
      },
    });
  }
}
