import { $inject, z } from "alepha";
import { users } from "alepha/api/users";
import { $repository, db, pageQuerySchema } from "alepha/orm";
import { $secure } from "alepha/security";
import { $action } from "alepha/server";

import { displayName } from "../../web/app/services/displayName.ts";
import { accountProjects } from "../entities/accountProjects.ts";
import { accounts } from "../entities/accounts.ts";
import { projects } from "../entities/projects.ts";
import { adminAccountResourceSchema } from "../schemas/adminAccountResourceSchema.ts";
import { AccountService } from "../services/AccountService.ts";

/**
 * Instance-wide view of every account, for the admin shell (#E206): which
 * project holds which provider's credential, where it is lent, and whether
 * it still works. Read only: an account is managed from its home project.
 * No secret, and no exception for the admin role.
 *
 * Gated on `admin:account:read`, the `admin:<thing>:<verb>` shape
 * `AdminHostController` uses.
 */
export class AdminAccountController {
  protected readonly url = "/admin/accounts";
  protected readonly group = "admin:accounts";
  protected readonly accounts = $repository(accounts);
  protected readonly links = $repository(accountProjects);
  protected readonly projects = $repository(projects);
  protected readonly users = $repository(users);
  protected readonly service = $inject(AccountService);

  public readonly findAccounts = $action({
    method: "GET",
    path: this.url,
    group: this.group,
    use: [$secure({ permissions: ["admin:account:read"] })],
    description: "List every account on this instance, newest first",
    schema: {
      query: pageQuerySchema.extend({
        search: z.string().optional(),
        provider: z.string().optional(),
      }),
      response: db.page(adminAccountResourceSchema),
    },
    handler: async ({ query }) => {
      const where = this.accounts.createQueryWhere();
      if (query.search) {
        where.name = { ilike: `%${query.search}%` };
      }
      if (query.provider) {
        where.provider = { eq: query.provider };
      }
      query.sort ??= "-createdAt";
      const result = await this.accounts.paginate(
        query,
        { where },
        { count: true },
      );
      // Three extra queries for the whole page, never per row.
      const ids = result.content.map((row) => row.id);
      const creatorIds = [
        ...new Set(
          result.content.flatMap((row) =>
            row.createdBy ? [row.createdBy] : [],
          ),
        ),
      ];
      const [links, creators, named] = await Promise.all([
        ids.length
          ? this.links.findMany({
              where: { accountId: { inArray: ids } },
              columns: ["accountId", "projectId"],
            })
          : [],
        creatorIds.length
          ? this.users.findMany({ where: { id: { inArray: creatorIds } } })
          : [],
        ids.length
          ? this.projects.findMany({
              where: {
                id: {
                  inArray: [
                    ...new Set(result.content.map((row) => row.projectId)),
                  ],
                },
              },
              columns: ["id", "title", "slug"],
            })
          : [],
      ]);
      const names = new Map(
        creators.map((creator) => [creator.id, displayName(creator)]),
      );
      return {
        ...result,
        content: result.content.map((row) => {
          const project = named.find((it) => it.id === row.projectId);
          const creatorName = row.createdBy
            ? names.get(row.createdBy)
            : undefined;
          return {
            id: row.id,
            name: row.name,
            provider: row.provider,
            capabilities: [...row.capabilities],
            ...(row.hint ? { hint: row.hint } : {}),
            status: this.service.statusOf(row),
            ...(row.expiresAt ? { expiresAt: row.expiresAt } : {}),
            ...(row.lastVerifiedAt
              ? { lastVerifiedAt: row.lastVerifiedAt }
              : {}),
            ...(row.lastUsedAt ? { lastUsedAt: row.lastUsedAt } : {}),
            createdAt: String(row.createdAt),
            project: {
              id: row.projectId,
              title: project?.title ?? "",
              ...(project?.slug ? { slug: project.slug } : {}),
            },
            loans: links.filter(
              (link) =>
                link.accountId === row.id && link.projectId !== row.projectId,
            ).length,
            ...(row.createdBy
              ? {
                  createdBy: {
                    id: row.createdBy,
                    ...(creatorName ? { name: creatorName } : {}),
                  },
                }
              : {}),
          };
        }),
      };
    },
  });
}
