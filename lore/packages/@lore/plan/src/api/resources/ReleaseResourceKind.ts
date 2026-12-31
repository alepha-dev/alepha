import { ResourceRegistry } from "@lore/core/api";
import { $inject } from "alepha";
import { $repository } from "alepha/orm";

import { releases } from "../entities/releases.ts";

/**
 * The `release` resource (`#R`), registered by Work. Addressed by its
 * per-project `number`; its page by its TAG (`/releases/0.28.0`), which is why
 * a ref carries one.
 */
export class ReleaseResourceKind {
  protected readonly resources = $inject(ResourceRegistry);
  protected readonly releases = $repository(releases);

  constructor() {
    this.resources.register({
      kind: "release",
      letter: "R",
      order: 50,
      permission: "release:read",
      page: {
        name: "projectRelease",
        params: (ref) => ({ releaseTag: ref.tag ?? "" }),
      },
      resolveNumbers: async (projectId, numbers) => {
        const unique = this.resources.validNumbers(numbers);
        if (unique.length === 0) return new Map();
        const rows = await this.releases.findMany({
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
        const rows = await this.releases.findMany({
          where: { id: { inArray: numericIds } },
          columns: ["id", "number", "title", "tag"],
        });
        return rows.map((r) => ({
          id: String(r.id),
          shortId: r.number,
          title: r.title,
          tag: r.tag,
        }));
      },
      search: {
        numberOnly: true,
        find: async ({ projectIds, number }) => {
          if (number === undefined) return [];
          const rows = await this.releases.findMany({
            where: {
              projectId: { inArray: [...projectIds] },
              number: { eq: number },
            },
          });
          return rows.map((r) => ({
            projectId: r.projectId,
            kind: "release" as const,
            id: String(r.id),
            shortId: r.number,
            // The tag is how a release is named everywhere else (`0.28.0`),
            // and the title only where one was given beside it.
            title:
              r.tag && r.tag !== r.title ? `${r.tag} - ${r.title}` : r.title,
            tag: r.tag ?? undefined,
          }));
        },
      },
    });
  }
}
