import { $inject } from "alepha";
import { $repository } from "alepha/orm";

import type { RepositoryKey } from "../entities/projectRepositories.ts";
import { pullRequests } from "../entities/pullRequests.ts";
import { ProjectRepositoryService } from "../services/ProjectRepositoryService.ts";
import { ResourceRegistry, type ResourceRef } from "./ResourceRegistry.ts";

/**
 * The `pull_request` resource (`#PR<number>`), registered by Core (#Q5696).
 *
 * Resolves against the project's single connected repository (`pull_requests`
 * table — GitHub, GitLab, and native Lore Git alike). Native Lore Git repos
 * require `code:read`; external GitHub/GitLab repos require `project:read` so
 * projects without the `build` capability still find their PRs in ⌘K and links.
 */
export class PullRequestResourceKind {
  protected readonly resources = $inject(ResourceRegistry);
  protected readonly repositories = $inject(ProjectRepositoryService);
  protected readonly pullRequests = $repository(pullRequests);

  constructor() {
    this.resources.register({
      kind: "pull_request",
      letter: "PR",
      order: 65,
      permission: "project:read",
      canRead: async (projectId, holds) => {
        const connection = await this.repositories.latestOf(projectId);
        if (!connection) return false;
        return connection.codeProvider === "lore"
          ? holds("code:read")
          : holds("project:read");
      },
      page: {
        name: "codeRepoPull",
        params: (ref) => ({ number: String(ref.shortId) }),
      },
      resolveNumbers: async (projectId, numbers) => {
        const unique = this.resources.validNumbers(numbers);
        if (unique.length === 0) return new Map();
        const connection = await this.repositories.latestOf(projectId);
        if (!connection) return new Map();
        const rows = await this.pullRequests.findMany({
          where: {
            ...this.keyWhere(connection),
            number: { inArray: unique },
          },
          columns: ["id", "number"],
        });
        return new Map(rows.map((r) => [r.number, r.id]));
      },
      describe: async (projectId, ids) => {
        if (ids.length === 0) return [];
        const rows = await this.pullRequests.findMany({
          where: {
            projectId: { eq: projectId },
            id: { inArray: [...ids] },
          },
          columns: ["id", "number", "title", "state", "codeProvider", "url"],
        });
        return rows.map((r) => ({
          id: r.id,
          shortId: r.number,
          title: r.title,
          status: r.state,
          ...(r.codeProvider !== "lore" ? { url: r.url } : {}),
        }));
      },
      describeMany: async (idsByProject) => {
        const out = new Map<number, ResourceRef[]>();
        const allIds = [...new Set([...idsByProject.values()].flat())];
        if (allIds.length === 0) {
          for (const projectId of idsByProject.keys()) out.set(projectId, []);
          return out;
        }
        const rows = await this.pullRequests.findMany({
          where: {
            projectId: { inArray: [...idsByProject.keys()] },
            id: { inArray: allIds },
          },
          columns: [
            "id",
            "projectId",
            "number",
            "title",
            "state",
            "codeProvider",
            "url",
          ],
        });
        const byProject = new Map<number, Map<string, ResourceRef>>();
        for (const r of rows) {
          let map = byProject.get(r.projectId);
          if (!map) {
            map = new Map();
            byProject.set(r.projectId, map);
          }
          map.set(r.id, {
            id: r.id,
            shortId: r.number,
            title: r.title,
            status: r.state,
            ...(r.codeProvider !== "lore" ? { url: r.url } : {}),
          });
        }
        for (const [projectId, ids] of idsByProject) {
          const map = byProject.get(projectId);
          out.set(
            projectId,
            map
              ? ids
                  .map((id) => map.get(id))
                  .filter((ref): ref is ResourceRef => ref !== undefined)
              : [],
          );
        }
        return out;
      },
      search: {
        numberOnly: true,
        find: async ({ projectId, number }) => {
          if (number === undefined) return [];
          const connection = await this.repositories.latestOf(projectId);
          if (!connection) return [];
          const rows = await this.pullRequests.findMany({
            where: {
              ...this.keyWhere(connection),
              number: { eq: number },
            },
            limit: 1,
          });
          return rows.map((r) => ({
            kind: "pull_request" as const,
            id: r.id,
            shortId: r.number,
            title: r.title,
            description: `${r.state} · ${r.headRef} → ${r.baseRef}`,
            ...(r.codeProvider !== "lore" ? { url: r.url } : {}),
          }));
        },
      },
    });
  }

  protected keyWhere(key: RepositoryKey) {
    return {
      codeProvider: { eq: key.codeProvider },
      baseUrl: { eq: key.baseUrl },
      repositoryId: { eq: key.repositoryId },
    };
  }
}
