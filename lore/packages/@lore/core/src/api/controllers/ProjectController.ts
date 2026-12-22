import { $inject, Alepha, z } from "alepha";
import {
  MemberService as OrganizationMemberService,
  organizationMembers,
} from "alepha/api/organizations";
import { users } from "alepha/api/users";
import { db, pageQuerySchema } from "alepha/orm";
import {
  $secure,
  OwnedResourceProvider,
  type UserAccountToken,
} from "alepha/security";
import { $action, okSchema } from "alepha/server";
import { $etag } from "alepha/server/etag";

import { type Project, projects } from "../entities/projects.ts";
import { assignedWorkItemSchema } from "../schemas/assignedWorkItemSchema.ts";
import { capabilityKeySchema } from "../schemas/capabilityKeySchema.ts";
import { JOB_MERGE_POLICIES } from "../schemas/jobMergePolicy.ts";
import { kanbanColumnConfigSchema } from "../schemas/kanbanColumnSchema.ts";
import { paletteColorSchema } from "../schemas/paletteColorSchema.ts";
import { projectActivityRowSchema } from "../schemas/projectActivityRowSchema.ts";
import { projectNameAvailabilitySchema } from "../schemas/projectNameAvailabilitySchema.ts";
import { projectRepositoryUrlSchema } from "../schemas/projectRepositoryUrlSchema.ts";
import {
  projectOverviewResourceSchema,
  projectResourceSchema,
} from "../schemas/projectResourceSchema.ts";
import { projectTitleSchema } from "../schemas/projectTitleSchema.ts";
import { projectUserSchema } from "../schemas/projectUserSchema.ts";
import { REVIEW_POLICIES } from "../schemas/reviewPolicy.ts";
import { $ownsProject } from "../security/$ownsProject.ts";
import { CoreBuckets } from "../services/CoreBuckets.ts";
import { LoreAudits } from "../services/LoreAudits.ts";
import { ProjectActivityService } from "../services/ProjectActivityService.ts";
import { ProjectArchiveGuard } from "../services/ProjectArchiveGuard.ts";
import { ProjectDeletionService } from "../services/ProjectDeletionService.ts";
import { ProjectMembershipService } from "../services/ProjectMembershipService.ts";
import { ProjectOverviewService } from "../services/ProjectOverviewService.ts";
import { ProjectReaderPermissions } from "../services/ProjectReaderPermissions.ts";
import { ProjectResourceMapper } from "../services/ProjectResourceMapper.ts";
import { ProjectSecurityService } from "../services/ProjectSecurityService.ts";

export class ProjectController {
  protected readonly alepha = $inject(Alepha);
  protected readonly projectDeletion = $inject(ProjectDeletionService);
  protected readonly memberService = $inject(OrganizationMemberService);
  protected readonly owned = $inject(OwnedResourceProvider);
  protected readonly projectMapper = $inject(ProjectResourceMapper);
  protected readonly projectSecurity = $inject(ProjectSecurityService);
  protected readonly audits = $inject(LoreAudits);
  protected readonly readers = $inject(ProjectReaderPermissions);
  protected readonly buckets = $inject(CoreBuckets);
  protected readonly membership = $inject(ProjectMembershipService);
  protected readonly activity = $inject(ProjectActivityService);
  protected readonly overview = $inject(ProjectOverviewService);

  public get iconBucket() {
    return this.buckets.projectIcons;
  }

  /**
   * Project-member gate: the project creator, or any user holding a
   * membership in it. Only an identity built unrestricted (the system user)
   * bypasses both; an instance admin does not (#Q4538).
   */
  protected ownsProject(requires: string | string[]) {
    return $ownsProject({ requires, param: "id" });
  }

  /**
   * The act that is the owner's alone.
   */
  protected ownsAsOwner(requires: string | string[]) {
    return $ownsProject({ requires, param: "id", whenArchived: "allow" });
  }

  /**
   * Whether a title is free, asked by the creation wizard as the name is
   * typed so Next can refuse a taken name on step 1 instead of at submit.
   */
  checkProjectName = $action({
    use: [$secure({ permissions: ["project:create"] })],
    method: "GET",
    path: "/project-name-availability",
    schema: {
      query: z.object({
        title: z.text(),
      }),
      response: projectNameAvailabilitySchema,
    },
    handler: async ({ query }) => this.overview.checkProjectName(query.title),
  });

  /**
   * Creates the organization, the project, its owner and its capabilities.
   */
  createProject = $action({
    method: "POST",
    path: "/createProject",
    use: [$secure({ permissions: ["project:create"] })],
    schema: {
      body: projects.insertSchema.pick({ title: true, icon: true }).extend({
        title: projectTitleSchema,
        capabilities: z
          .array(
            z.object({
              key: capabilityKeySchema,
              options: z.record(z.text(), z.boolean()).optional(),
            }),
          )
          .refine(
            (list) => new Set(list.map((it) => it.key)).size === list.length,
            {
              message: "Each capability may be listed only once.",
            },
          )
          .optional(),
      }),
      response: projectResourceSchema.extend({
        pinned: z.boolean(),
      }),
    },
    handler: async ({ body, user }) => this.overview.createProject(body, user),
  });

  getMyProjects = $action({
    path: "/getMyProjects",
    method: "GET",
    use: [
      $secure({ permissions: ["project:read"] }),
      $etag({
        control: { private: true, noCache: true },
      }),
    ],
    description: "Get all projects for the authenticated user",
    schema: {
      query: pageQuerySchema,
      response: z.array(projectResourceSchema),
    },
    handler: async ({ user, query }) => {
      const size = query.size ?? 10;
      const page = query.page ?? 0;

      return this.membership.listProjectsOf(user.id, (all) =>
        all.slice(page * size, page * size + size),
      );
    },
  });

  /**
   * Every project the user is a member of, newest activity first, unpaged.
   */
  public async listProjectsOf(
    userId: string,
    select: (all: Project[]) => Project[] = (all) => all,
  ) {
    return this.membership.listProjectsOf(userId, select);
  }

  /**
   * One-shot Home page bootstrap: every project the user is a member of
   * (no cap — the per-user ownership limit keeps the list bounded), plus
   * the quota state needed to gate the "Create project" CTA.
   */
  getHomeOverview = $action({
    path: "/getHomeOverview",
    method: "GET",
    use: [$secure({ permissions: ["project:read"] })],
    schema: {
      response: z.object({
        projects: z.array(projectOverviewResourceSchema),
        totalCount: z.integer(),
        ownedCount: z.integer(),
        maxProjects: z.integer(),
        canCreate: z.boolean(),
        createRefusal: z.enum(["permission", "limit"]).optional(),
        dock: z.array(z.integer()),
      }),
    },
    handler: async ({ user }) => this.overview.getHomeOverview(user),
  });

  getProjectUsers = $action({
    path: "/getProjectUsers/:id",
    method: "GET",
    use: [this.ownsProject("project:read")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      query: z.object({
        assignable: z.boolean().optional(),
        ranks: z.boolean().optional(),
      }),
      response: z.array(projectUserSchema),
    },
    handler: async ({ params, query, user }) =>
      this.membership.getProjectUsers(params.id, query, user),
  });

  /**
   * A project's members, gate already passed.
   */
  public async membersOf(projectId: number) {
    return this.membership.membersOf(projectId);
  }

  /**
   * The project's Activity table: every recorded write, newest first.
   */
  getProjectActivity = $action({
    method: "GET",
    use: [this.ownsProject("project:read")],
    path: "/projects/:id/activity",
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      query: pageQuerySchema.extend({
        userId: z.uuid().optional(),
        delegate: z
          .text()
          .describe("One bot: a built-in's handle, or a project bot's id")
          .optional(),
        delegated: z
          .boolean()
          .describe("false: leave out what bots did for the account")
          .optional(),
        type: z.text().optional(),
        action: z.text().optional(),
        resourceType: z.text().optional(),
        resourceId: z.text().optional(),
        after: z.datetime().optional(),
        createdAt: z.dateRange().optional(),
      }),
      response: db.page(projectActivityRowSchema),
    },
    handler: async ({ params, query, user }) => {
      const reader = await this.readers.ofOne(user, this.owned.get<Project>());
      return this.activity.activityPage(params.id, query, {
        reader,
        user,
        metadata: this.readers.grants(reader, "member:read"),
      });
    },
  });

  /**
   * The Activity table's read, gate already passed.
   */
  public async activityPage(
    projectId: number,
    query: Parameters<ProjectActivityService["activityPage"]>[1],
    options: Parameters<ProjectActivityService["activityPage"]>[2],
  ) {
    return this.activity.activityPage(projectId, query, options);
  }

  /**
   * What the Activity table's two dropdowns offer.
   */
  getProjectActivityFilters = $action({
    method: "GET",
    use: [this.ownsProject("project:read")],
    path: "/projects/:id/activity/filters",
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      response: z.object({
        types: z.array(z.text()),
        actions: z.array(z.text()),
        pairs: z.array(z.object({ type: z.text(), action: z.text() })),
        bots: z
          .array(z.object({ key: z.text(), name: z.text(), sprite: z.text() }))
          .describe("The bots `delegate` filters by"),
      }),
    },
    handler: async ({ params, user }) =>
      this.activity.activityFilters(params.id, user, this.owned.get<Project>()),
  });

  updateProjectById = $action({
    method: "POST",
    path: "/updateProjectById/:id",
    use: [this.ownsProject("project:update")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      body: z.object({
        title: projectTitleSchema.optional(),
        icon: z.uuid().nullable().optional(),
        preferredLanguage: z.string().max(8).nullable().optional(),
        repositoryUrl: projectRepositoryUrlSchema.nullable().optional(),
        retentionDays: z.integer().min(1).max(3_650).nullable().optional(),
        coverageTarget: z.integer().min(0).max(100).nullable().optional(),
        trustServerErrors: z.boolean().nullable().optional(),
        // Quiet hours after deploy before linked errors auto-resolve (#Q5388).
        // `0` disables; `null` clears the override → 24h default.
        errorAutoResolveHours: z
          .integer()
          .min(0)
          .max(720)
          .nullable()
          .optional(),
        jobMergePolicy: z.enum(JOB_MERGE_POLICIES).nullable().optional(),
        reviewPolicy: z.enum(REVIEW_POLICIES).nullable().optional(),
        tagColors: z.record(z.text(), paletteColorSchema).nullable().optional(),
        kanbanColumnConfig: kanbanColumnConfigSchema.nullable().optional(),
      }),
      response: projectResourceSchema,
    },
    handler: async ({ body, user }) =>
      this.overview.updateProject(this.owned.get<Project>(), body, user),
  });

  getProjectById = $action({
    path: "/getProjectById/:id",
    method: "GET",
    use: [this.ownsProject("project:read")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      response: projectResourceSchema.extend({
        member: organizationMembers.schema.optional(),
        quests: z.array(assignedWorkItemSchema),
        memberCount: z.integer(),
        permissions: z.array(z.text()),
        rank: z.object({ key: z.text(), name: z.text() }).optional(),
      }),
    },
    handler: async ({ user }) =>
      this.overview.getProjectByIdDetail(this.owned.get<Project>(), user),
  });

  /**
   * Resolve a project by its URL slug.
   */
  getProjectBySlug = $action({
    use: [$secure({ permissions: ["project:read"], privileged: "identity" })],
    method: "GET",
    path: "/projects/by-slug/:slug",
    schema: {
      params: z.object({
        slug: z.string(),
      }),
      response: projectResourceSchema.extend({
        member: organizationMembers.schema.optional(),
        quests: z.array(assignedWorkItemSchema),
        memberCount: z.integer(),
        permissions: z.array(z.text()),
        rank: z.object({ key: z.text(), name: z.text() }).optional(),
      }),
    },
    handler: async ({ params, user }) =>
      this.overview.getProjectBySlugDetail(params.slug, user),
  });

  getProjectMembers = $action({
    path: "/getProjectMembers/:id",
    method: "GET",
    use: [
      $etag({
        control: { private: true, noCache: true },
      }),
      this.ownsProject("member:read"),
    ],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      response: z.array(
        organizationMembers.schema.extend({
          user: users.schema,
        }),
      ),
    },
    handler: async ({ params }) => this.membership.getProjectMembers(params.id),
  });

  deleteProjectById = $action({
    method: "POST",
    path: "/deleteProjectById/:id",
    use: [this.ownsAsOwner("project:delete")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      response: okSchema,
    },
    handler: async ({ params, user }) => {
      const deleted = await this.projectDeletion.deleteProject(params.id);

      if (deleted) {
        await this.audits.project.logSuccess("delete", {
          ...this.audits.actor(user),
          severity: "warning",
          resourceType: "project",
          resourceId: String(deleted.id),
          description: deleted.title,
        });
      }

      return { ok: true };
    },
  });

  archiveProject = $action({
    use: [this.ownsAsOwner("project:delete")],
    method: "POST",
    path: "/projects/:id/archive",
    schema: {
      params: z.object({ id: z.integer() }),
      response: projectResourceSchema,
    },
    handler: async ({ user }) =>
      this.setArchived(this.owned.get<Project>(), true, user),
  });

  unarchiveProject = $action({
    use: [this.ownsAsOwner("project:delete")],
    method: "POST",
    path: "/projects/:id/unarchive",
    schema: {
      params: z.object({ id: z.integer() }),
      response: projectResourceSchema,
    },
    handler: async ({ user }) =>
      this.setArchived(this.owned.get<Project>(), false, user),
  });

  protected async setArchived(
    project: Project,
    archived: boolean,
    user: UserAccountToken,
  ) {
    await this.alepha
      .inject(ProjectArchiveGuard)
      .setArchived(project, archived, user);

    return this.projectMapper.toResource(
      project,
      await this.projectSecurity.capabilityRowsOf(project.id),
    );
  }

  leaveProject = $action({
    method: "POST",
    path: "/leaveProject/:id",
    use: [$secure({ permissions: ["project:read"] })],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      response: okSchema,
    },
    handler: async ({ params, user }) => {
      await this.memberService.leave(
        await this.projectSecurity.organizationIdOf(params.id),
        user,
      );
      return { ok: true };
    },
  });

  transferOwnership = $action({
    use: [this.ownsProject("member:manage")],
    method: "POST",
    path: "/projects/:id/transfer",
    schema: {
      params: z.object({ id: z.integer() }),
      body: z.object({
        userId: z.uuid(),
        rank: z.text({ maxLength: 64 }).optional(),
      }),
      response: okSchema,
    },
    handler: async ({ body, user }) => {
      const project = this.owned.get<Project>();
      await this.memberService.transfer(
        project.organizationId!,
        body.userId,
        body.rank,
        user,
      );

      return { ok: true };
    },
  });

  removeMember = $action({
    method: "POST",
    path: "/removeMember/:id/:userId",
    use: [this.ownsProject("member:manage")],
    schema: {
      params: z.object({
        id: z.integer(),
        userId: z.uuid(),
      }),
      response: okSchema,
    },
    handler: async ({ params, user }) => {
      const project = this.owned.get<Project>();
      await this.memberService.remove(
        project.organizationId!,
        params.userId,
        user,
      );

      return { ok: true };
    },
  });
}
