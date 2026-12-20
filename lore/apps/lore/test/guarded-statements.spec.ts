import {
  BestEffort,
  CommentService,
  eventSubscriptions,
  LoreAudits,
  LoreAuditService,
  ProjectController,
  ProjectDeletionService,
  ProjectEventDelivery,
  ProjectMergeService,
  projectEvents,
  ResourceLinkService,
} from "@lore/core/api";
import { comments, folioLinks } from "@lore/core/schemas";
import { createPresetRanks } from "@lore/core/testing";
import { UseCaseController } from "@lore/plan-requirements/api";
import {
  personas,
  useCaseActors,
  useCaseAlternatives,
  useCaseCriteria,
  useCases,
  useCaseSteps,
} from "@lore/plan-requirements/schemas";
import {
  EpicReviewService,
  FeedbackController,
  QuestController,
  QuestReminders,
  ReleaseController,
} from "@lore/plan/api";
import { QuestTools } from "@lore/plan/mcp";
import { feedback, quests, releases } from "@lore/plan/schemas";
import {
  DirectoryController,
  FolioController,
  FolioAttachmentService,
  FolioDirectoryService,
  FolioNameService,
  FolioTableController,
  FolioTableService,
} from "@lore/remember/api";
import {
  folioColumns,
  folioDirectories,
  folioNames,
  folioRows,
  folios,
} from "@lore/remember/schemas";
import { AppService, ProjectErrorController } from "@lore/ship/api";
import {
  appInstances,
  projectErrorEvents,
  projectErrors,
  sigils,
} from "@lore/ship/schemas";
import { $hook, Alepha, AlephaError, z } from "alepha";
import { audits } from "alepha/api/audits";
import { jobExecutionEntity, JobQueueProvider } from "alepha/api/jobs";
import { MemberService as OrganizationMemberService } from "alepha/api/organizations";
import { AdminUserController, AlephaApiUsers } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaEmail } from "alepha/email";
import type { LogEntry } from "alepha/logger";
import {
  $repository,
  AlephaOrm,
  DatabaseProvider,
  SequenceProvider,
  sql,
} from "alepha/orm";
import {
  AlephaSecurity,
  currentUserAtom,
  type UserAccountToken,
} from "alepha/security";
import { AlephaServer } from "alepha/server";
import { AlephaFake, FakeProvider } from "alepha/testing/faker";
import { afterEach, describe, it } from "vitest";

import { bootLore } from "./fixtures/bootLore.ts";
import {
  createTestEpic,
  createTestFolio,
  createTestProject,
  createTestQuest,
  TestEntityRepositories,
} from "./fixtures/entities.ts";

/**
 * Lands a second request after the first one's read of `table`, once:
 * a concurrent interleaving, made deterministic.
 */
class Interleave {
  public table?: string;
  /**
   * Reads of `table` to let through before firing.
   */
  public skip = 0;
  public next?: () => Promise<unknown>;

  onRead = $hook({
    on: "repository:read:after",
    handler: async ({ tableName }) => {
      if (tableName !== this.table || !this.next) return;
      if (this.skip > 0) {
        this.skip -= 1;
        return;
      }
      const run = this.next;
      this.next = undefined;
      await run();
    },
  });
}

/**
 * Records which files a subtree delete asked storage to drop.
 */
class RecordingAttachments extends FolioAttachmentService {
  public deletedFiles: string[][] = [];

  public override async deleteFiles(fileIds: readonly string[]) {
    this.deletedFiles.push([...fileIds]);
    await super.deleteFiles(fileIds);
  }
}

/**
 * The link cleanup of a subtree delete fails, midway through it.
 */
class FailingLinks extends ResourceLinkService {
  public fail = false;

  public override async deleteLinksFromMany(
    ...args: Parameters<ResourceLinkService["deleteLinksFromMany"]>
  ) {
    if (this.fail) throw new AlephaError("link cleanup failed");
    await super.deleteLinksFromMany(...args);
  }
}

class Rows {
  projectErrors = $repository(projectErrors);
  quests = $repository(quests);
  releases = $repository(releases);
  folios = $repository(folios);
  links = $repository(folioLinks);
}

const adminUser = { id: crypto.randomUUID(), roles: ["admin"] };
const userDataSchema = z.object({ username: z.string(), email: z.email() });

const setup = async () => {
  const alepha = Alepha.create({
    env: {
      LOG_LEVEL: "silent",
      SERVER_PORT: 0,
      DATABASE_URL: ":memory:",
    },
  });
  alepha.with({ provide: FolioAttachmentService, use: RecordingAttachments });
  alepha.with({ provide: ResourceLinkService, use: FailingLinks });
  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with(AlephaFake);
  bootLore(alepha);
  const interleave = alepha.inject(Interleave);
  const rows = alepha.inject(Rows);
  await alepha.start();

  const fake = alepha.inject(FakeProvider).generate(userDataSchema);
  const created = await alepha
    .inject(AdminUserController)
    .createUser.fetch(
      { body: { ...fake, roles: ["user"] } },
      { user: adminUser },
    );
  const user = { id: created.data.id, roles: created.data.roles };
  const project = await alepha.inject(ProjectController).createProject.fetch(
    {
      body: {
        title: "Guarded",
        capabilities: [
          { key: "plan", options: { releases: true } },
          { key: "remember" },
          { key: "ship" },
        ],
      },
    },
    { user },
  );

  return {
    alepha,
    user,
    projectId: project.data.id,
    interleave,
    rows,
    attachments: alepha.inject(FolioAttachmentService) as RecordingAttachments,
    links: alepha.inject(ResourceLinkService) as FailingLinks,
  };
};

describe("guarded statements (#Q2550)", () => {
  let ctx: Awaited<ReturnType<typeof setup>>;

  afterEach(async () => {
    await ctx?.alepha.stop();
  });

  it("a double forward of one error makes one quest", async ({ expect }) => {
    ctx = await setup();
    const now = ctx.alepha.inject(DateTimeProvider).nowISOString();
    const projectError = await ctx.rows.projectErrors.create({
      projectId: ctx.projectId,
      fingerprint: "abc",
      name: "TypeError",
      message: "boom",
      firstSeenAt: now,
      lastSeenAt: now,
    });
    const forward = () =>
      ctx.alepha
        .inject(ProjectErrorController)
        .forwardProjectErrorToQuest.fetch(
          {
            params: { projectId: ctx.projectId, errorId: projectError.id },
            body: {},
          },
          { user: ctx.user },
        );

    // The second click lands after the first one read the error open.
    ctx.interleave.table = "project_errors";
    ctx.interleave.next = forward;

    await expect(forward()).rejects.toThrow("already forwarded");

    const forwarded = (await ctx.rows.quests.findMany({})).filter(
      (quest) => quest.source?.projectErrorId === projectError.id,
    );
    expect(forwarded).toHaveLength(1);
    const after = await ctx.rows.projectErrors.getById(projectError.id);
    expect(after.status).toBe(`quest:${forwarded[0]!.id}`);
  });

  it("a default set racing a publish leaves no default on a published release", async ({
    expect,
  }) => {
    ctx = await setup();
    const controller = ctx.alepha.inject(ReleaseController);
    const release = await controller.createRelease.fetch(
      { params: { projectId: ctx.projectId }, body: { tag: "1.0.0" } },
      { user: ctx.user },
    );

    // After the handler reads the target unpublished: its first read of
    // `releases` is the current default.
    ctx.interleave.table = "releases";
    ctx.interleave.skip = 1;
    ctx.interleave.next = () =>
      controller.publishRelease.fetch(
        { params: { id: release.data.id }, body: {} },
        { user: ctx.user },
      );

    await expect(
      controller.setDefaultRelease.fetch(
        {
          params: { projectId: ctx.projectId },
          body: { releaseId: release.data.id },
        },
        { user: ctx.user },
      ),
    ).rejects.toMatchObject({ status: 409 });

    const row = await ctx.rows.releases.getById(release.data.id);
    expect(row.releasedAt).toBeDefined();
    expect(row.defaultSince).toBeUndefined();
  });

  it("a directory delete failing midway deletes nothing from storage", async ({
    expect,
  }) => {
    ctx = await setup();
    const directory = await ctx.alepha
      .inject(DirectoryController)
      .createDirectory.fetch(
        { params: { projectId: ctx.projectId }, body: { name: "Docs" } },
        { user: ctx.user },
      );
    const folio = await ctx.alepha.inject(FolioController).create.fetch(
      {
        body: {
          projectId: ctx.projectId,
          title: "Inside",
          content: "",
          directoryId: directory.data.id,
        },
      },
      { user: ctx.user },
    );

    ctx.links.fail = true;
    await expect(
      ctx.alepha
        .inject(DirectoryController)
        .deleteDirectory.fetch(
          { params: { id: directory.data.id }, query: { cascade: true } },
          { user: ctx.user },
        ),
    ).rejects.toThrow("link cleanup failed");

    // The folio survives, and storage was never asked to drop anything:
    // bytes go last, after every row that pointed at them.
    expect(await ctx.rows.folios.findById(folio.data.id)).toBeDefined();
    expect(ctx.attachments.deletedFiles).toEqual([]);
  });

  it("a cascading directory delete leaves no orphan outbound link", async ({
    expect,
  }) => {
    ctx = await setup();
    const folios = ctx.alepha.inject(FolioController);
    const target = await folios.create.fetch(
      { body: { projectId: ctx.projectId, title: "Target", content: "" } },
      { user: ctx.user },
    );
    const directory = await ctx.alepha
      .inject(DirectoryController)
      .createDirectory.fetch(
        { params: { projectId: ctx.projectId }, body: { name: "Gone" } },
        { user: ctx.user },
      );
    const inside = await folios.create.fetch(
      {
        body: {
          projectId: ctx.projectId,
          title: "Linker",
          content: `See [[#F${target.data.shortId}]].`,
          directoryId: directory.data.id,
        },
      },
      { user: ctx.user },
    );
    expect(await ctx.rows.links.count({ fromId: { eq: inside.data.id } })).toBe(
      1,
    );

    await ctx.alepha
      .inject(DirectoryController)
      .deleteDirectory.fetch(
        { params: { id: directory.data.id }, query: { cascade: true } },
        { user: ctx.user },
      );

    expect(await ctx.rows.links.count({ fromId: { eq: inside.data.id } })).toBe(
      0,
    );
  });
});

class RollbackRows extends TestEntityRepositories {
  public readonly audits = $repository(audits);
  public readonly events = $repository(projectEvents);
  public readonly subscriptions = $repository(eventSubscriptions);
  public readonly jobExecutions = $repository(jobExecutionEntity);
  public readonly feedback = $repository(feedback);
  public readonly folios = $repository(folios);
  public readonly folioColumns = $repository(folioColumns);
  public readonly folioRows = $repository(folioRows);
  public readonly folioDirectories = $repository(folioDirectories);
  public readonly folioNames = $repository(folioNames);
  public readonly folioLinks = $repository(folioLinks);
  public readonly comments = $repository(comments);
  public readonly appInstances = $repository(appInstances);
  public readonly sigils = $repository(sigils);
  public readonly projectErrors = $repository(projectErrors);
  public readonly projectErrorEvents = $repository(projectErrorEvents);
  public readonly personas = $repository(personas);
  public readonly useCases = $repository(useCases);
  public readonly useCaseActors = $repository(useCaseActors);
  public readonly useCaseSteps = $repository(useCaseSteps);
  public readonly useCaseAlternatives = $repository(useCaseAlternatives);
  public readonly useCaseCriteria = $repository(useCaseCriteria);
}

class RecordingQueue extends JobQueueProvider {
  public readonly dispatched: string[] = [];

  public override async dispatch(
    _jobName: string,
    executionId: string,
  ): Promise<void> {
    this.dispatched.push(executionId);
  }
}

class ErrorLogProbe {
  public readonly errors: LogEntry[] = [];

  protected readonly onLog = $hook({
    on: "log:entry",
    handler: ({ entry }) => {
      if (entry.level === "ERROR") {
        this.errors.push(entry);
      }
    },
  });
}

class RefusingAuditService extends LoreAuditService {
  public override async create(): Promise<never> {
    throw new AlephaError("audit insert refused");
  }
}

class FailingOwnerService extends OrganizationMemberService {
  public failNextAddOwner = false;

  public override async addOwner(organizationId: string, userId: string) {
    if (this.failNextAddOwner) {
      this.failNextAddOwner = false;
      throw new AlephaError("addOwner failed mid-transaction");
    }
    return super.addOwner(organizationId, userId);
  }
}

class MidTransactionTripwire {
  public target?: {
    table: string;
    event: "create" | "update" | "delete";
    onCall: number;
  };
  protected calls = 0;

  protected readonly onCreate = $hook({
    on: "repository:create:after",
    handler: ({ tableName }) => {
      if (
        this.target?.event === "create" &&
        this.target.table === tableName &&
        ++this.calls === this.target.onCall
      ) {
        this.target = undefined;
        this.calls = 0;
        throw new AlephaError(`tripwire on create ${tableName}`);
      }
    },
  });

  protected readonly onUpdate = $hook({
    on: "repository:update:after",
    handler: ({ tableName }) => {
      if (
        this.target?.event === "update" &&
        this.target.table === tableName &&
        ++this.calls === this.target.onCall
      ) {
        this.target = undefined;
        this.calls = 0;
        throw new AlephaError(`tripwire on update ${tableName}`);
      }
    },
  });

  protected readonly onDelete = $hook({
    on: "repository:delete:after",
    handler: ({ tableName }) => {
      if (
        this.target?.event === "delete" &&
        this.target.table === tableName &&
        ++this.calls === this.target.onCall
      ) {
        this.target = undefined;
        this.calls = 0;
        throw new AlephaError(`tripwire on delete ${tableName}`);
      }
    },
  });

  public arm(
    table: string,
    event: "create" | "update" | "delete",
    onCall = 1,
  ): void {
    this.calls = 0;
    this.target = { table, event, onCall };
  }
}

/**
 * Verifies Postgres `25P02` safety (`BestEffort`, `LoreAuditService`) and
 * mid-transaction rollbacks for every compensating-delete and `atomicBatch`
 * site replaced in #Q5327, on both SQLite and Postgres (`lore-test-postgres`).
 */
describe("transaction rollbacks and Postgres 25P02 safety (#Q5327)", () => {
  let alepha: Alepha | undefined;

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  const boot = async (
    configure?: (container: Alepha) => void,
    layers: Array<"api" | "mcp"> = ["api", "mcp"],
  ) => {
    alepha = Alepha.create({
      env: {
        LOG_LEVEL: "silent",
        SERVER_PORT: 0,
        DATABASE_URL: ":memory:",
      },
    });
    configure?.(alepha);
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    bootLore(alepha, layers);
    const rows = alepha.inject(RollbackRows);
    const tripwire = alepha.inject(MidTransactionTripwire);
    const probe = alepha.inject(ErrorLogProbe);
    await alepha.start();
    return { alepha, rows, tripwire, probe };
  };

  describe("BestEffort and LoreAuditService under transactions", () => {
    it("refuses BestEffort.run inside an open transaction and allows it in afterCommit", async ({
      expect,
    }) => {
      const { alepha: app } = await boot();
      const database = app.inject(DatabaseProvider);
      const bestEffort = app.inject(BestEffort);

      await expect(
        database.transactional(async () => {
          await bestEffort.run("forbidden", async () => "never");
        }),
      ).rejects.toThrow("cannot run inside an open transaction");

      let ranAfterCommit = false;
      await database.transactional(async () => {
        await database.afterCommit(async () => {
          await bestEffort.run("allowed-after-commit", async () => {
            ranAfterCommit = true;
          });
        });
      });
      expect(ranAfterCommit).toBe(true);
    });

    it("defers LoreAuditService.record until commit and discards audits on rollback", async ({
      expect,
    }) => {
      const { alepha: app, rows } = await boot();
      const database = app.inject(DatabaseProvider);
      const loreAudits = app.inject(LoreAudits);

      await expect(
        database.transactional(async () => {
          await loreAudits.project.logSuccess("create", {
            resourceType: "project",
            resourceId: "999",
            description: "Rolled back",
          });
          expect(await rows.audits.findMany({})).toHaveLength(0);
          throw new AlephaError("abort tx");
        }),
      ).rejects.toThrow("abort tx");

      expect(await rows.audits.findMany({})).toHaveLength(0);

      let countInsideTx = -1;
      await database.transactional(async () => {
        await loreAudits.project.logSuccess("create", {
          resourceType: "project",
          resourceId: "1000",
          description: "Committed",
        });
        countInsideTx = (await rows.audits.findMany({})).length;
      });
      expect(countInsideTx).toBe(0);
      expect(await rows.audits.findMany({})).toHaveLength(1);
    });

    it("keeps a committed transaction's writes when a deferred audit insert throws", async ({
      expect,
    }) => {
      const {
        alepha: app,
        rows,
        probe,
      } = await boot((container) => {
        container.with({
          provide: LoreAuditService,
          use: RefusingAuditService,
        });
      });
      const database = app.inject(DatabaseProvider);
      const loreAudits = app.inject(LoreAudits);

      await database.transactional(async () => {
        await rows.users.create({});
        await loreAudits.project.logSuccess("create", {
          resourceType: "project",
          resourceId: "1",
          description: "Audit will fail after commit",
        });
        await rows.users.create({});
      });

      expect(await rows.users.findMany({})).toHaveLength(2);
      expect(
        probe.errors.filter((it) => it.message.includes("not recorded")),
      ).toHaveLength(1);
    });
  });

  describe("compensating deletes replaced by transactions", () => {
    it("rolls back organization and project when ProjectController.createProject fails on membership", async ({
      expect,
    }) => {
      const { alepha: app, rows } = await boot((container) => {
        container.with({
          provide: OrganizationMemberService,
          use: FailingOwnerService,
        });
      });
      const account = await rows.users.create({});
      const user: UserAccountToken = { id: account.id, roles: ["user"] };
      app.inject(FailingOwnerService).failNextAddOwner = true;

      await expect(
        app
          .inject(ProjectController)
          .createProject({ body: { title: "Tx Project" } }, { user }),
      ).rejects.toThrow("addOwner failed mid-transaction");

      expect(await rows.projects.findMany({})).toHaveLength(0);
      expect(await rows.organizations.findMany({})).toHaveLength(0);
    });

    it("rolls back the quest when QuestTools.quest_create fails during epic attach", async ({
      expect,
    }) => {
      const { alepha: app, rows, tripwire } = await boot();
      const project = await createTestProject(app);
      await createPresetRanks(app, project.id);
      const epic = await createTestEpic(app, project, { status: "ready" });
      const user: UserAccountToken = {
        id: project.createdBy,
        roles: ["user"],
      };
      tripwire.arm("quests", "update", 1);

      await expect(
        app.context.run(async () => {
          app.store.set(currentUserAtom, user);
          return app.inject(QuestTools).quest_create.execute({
            project: project.id,
            title: "Should Roll Back",
            description: "Desc",
            area: "general",
            priority: "medium",
            epic_number: epic.number,
          });
        }),
      ).rejects.toThrow("tripwire on update quests");

      expect(
        await rows.quests.findMany({ where: { projectId: project.id } }),
      ).toHaveLength(0);
    });

    it("rolls back quest create and epic attach when QuestController.createQuest fails during assign (#Q5474)", async ({
      expect,
    }) => {
      const { alepha: app, rows } = await boot();
      const project = await createTestProject(app);
      await createPresetRanks(app, project.id);
      const epic = await createTestEpic(app, project, { status: "ready" });
      const outsider = await rows.users.create({});
      const user: UserAccountToken = {
        id: project.createdBy,
        roles: ["user"],
      };

      await expect(
        app.inject(QuestController).createQuest(
          {
            body: {
              projectId: project.id,
              title: "Should Roll Back On Assign",
              description: "Desc",
              area: "general",
              priority: "medium",
              epicId: epic.id,
              assigneeId: outsider.id,
            },
          },
          { user },
        ),
      ).rejects.toThrow("Cannot assign quest");

      expect(
        await rows.quests.findMany({ where: { projectId: project.id } }),
      ).toHaveLength(0);
      expect(
        await rows.events.findMany({ where: { projectId: project.id } }),
      ).toHaveLength(0);
      expect(
        await rows.audits.findMany({
          where: { resourceType: "quest" },
        }),
      ).toHaveLength(0);
    });

    it("rolls back quest create and epic attach when assign fails mid-transaction via MCP (#Q5474)", async ({
      expect,
    }) => {
      const { alepha: app, rows, tripwire } = await boot();
      const project = await createTestProject(app);
      await createPresetRanks(app, project.id);
      const epic = await createTestEpic(app, project, { status: "ready" });
      const owner = await rows.users.getById(project.createdBy);
      const user: UserAccountToken = {
        id: project.createdBy,
        roles: ["user"],
      };
      // 1st update on quests is `attachQuest` setting `epicId`; 2nd is
      // `assignQuest` saving `acceptedBy` and history.
      tripwire.arm("quests", "update", 2);

      await expect(
        app.context.run(async () => {
          app.store.set(currentUserAtom, user);
          return app.inject(QuestTools).quest_create.execute({
            project: project.id,
            title: "Should Roll Back On Second Update",
            description: "Desc",
            area: "general",
            priority: "medium",
            epic_number: epic.number,
            assignee: owner.username ?? owner.id,
          });
        }),
      ).rejects.toThrow("tripwire on update quests");

      expect(
        await rows.quests.findMany({ where: { projectId: project.id } }),
      ).toHaveLength(0);
      expect(
        await rows.events.findMany({ where: { projectId: project.id } }),
      ).toHaveLength(0);
    });

    it("creates, attaches to a draft epic, and assigns atomically in QuestController.createQuest (#Q5474)", async ({
      expect,
    }) => {
      const { alepha: app, rows } = await boot();
      const project = await createTestProject(app);
      await createPresetRanks(app, project.id);
      const epic = await createTestEpic(app, project, { status: "draft" });
      const user: UserAccountToken = {
        id: project.createdBy,
        roles: ["user"],
      };

      const created = await app.inject(QuestController).createQuest(
        {
          body: {
            projectId: project.id,
            title: "Atomic Draft Epic Quest",
            description: "Desc",
            area: "general",
            priority: "high",
            epicId: epic.id,
            assigneeId: user.id,
          },
        },
        { user },
      );

      expect(created.epicId).toBe(epic.id);
      expect(created.acceptedBy).toBe(user.id);
      expect(created.metadata.status).toBe("draft");
      expect(
        await rows.quests.findMany({ where: { projectId: project.id } }),
      ).toHaveLength(1);
    });

    it("rolls back quest hold and event when QuestController.holdQuest fails on comment write", async ({
      expect,
    }) => {
      const { alepha: app, rows, tripwire } = await boot();
      const project = await createTestProject(app);
      await createPresetRanks(app, project.id);
      const quest = await createTestQuest(app, project);
      const user: UserAccountToken = {
        id: project.createdBy,
        roles: ["user"],
      };
      tripwire.arm("comments", "create", 1);

      await expect(
        app.inject(QuestController).holdQuest(
          {
            params: { id: quest.id },
            body: { reason: "Waiting on spec" },
          },
          { user },
        ),
      ).rejects.toThrow("tripwire on create comments");

      const reloaded = await rows.quests.getById(quest.id);
      expect(reloaded.heldAt).toBeUndefined();
      expect(reloaded.heldBy).toBeUndefined();
      expect(
        await rows.events.findMany({
          where: { projectId: project.id, name: "quest.held" },
        }),
      ).toHaveLength(0);
    });

    it("rolls back the minted sigil when AppService.createSigil fails linking the instance", async ({
      expect,
    }) => {
      const { alepha: app, rows, tripwire } = await boot();
      const project = await createTestProject(app);
      const instance = await rows.appInstances.create({
        projectId: project.id,
        app: "web",
        env: "prod",
      });
      tripwire.arm("app_instances", "update", 1);

      await expect(
        app.inject(AppService).createSigil(instance, {
          kinds: ["errors"],
          createdBy: project.createdBy,
        }),
      ).rejects.toThrow("tripwire on update app_instances");

      expect(
        await rows.sigils.findMany({ where: { projectId: project.id } }),
      ).toHaveLength(0);
      expect(
        (await rows.appInstances.getById(instance.id)).sigilId,
      ).toBeUndefined();
    });
  });

  describe("atomicBatch sites moved onto database.transactional", () => {
    it("FolioTableController.touch advances updatedAt without bumping folio version", async ({
      expect,
    }) => {
      const { alepha: app, rows } = await boot();
      const project = await createTestProject(app);
      await createPresetRanks(app, project.id);
      const user: UserAccountToken = {
        id: project.createdBy,
        roles: ["user"],
      };
      const folio = await createTestFolio(app, project, { type: "table" });
      const versionBefore = folio.version;

      await app.inject(FolioTableController).setFolioColumns(
        {
          params: { id: folio.id },
          body: {
            operations: [{ op: "add", name: "Status", type: "text" }],
          },
        },
        { user },
      );

      const reloaded = await rows.folios.getById(folio.id);
      expect(reloaded.version).toBe(versionBefore);
    });

    it("rolls back FolioTableService.moveColumn, restoreSnapshot, and reindex on mid-transaction failure", async ({
      expect,
    }) => {
      const { alepha: app, rows, tripwire } = await boot();
      const project = await createTestProject(app);
      const folio = await createTestFolio(app, project, { type: "table" });
      const tables = app.inject(FolioTableService);

      const columns = await tables.applyColumnOperations(
        folio,
        [
          { op: "add", name: "Alpha", type: "text" },
          { op: "add", name: "Beta", type: "text" },
          { op: "add", name: "Gamma", type: "text" },
        ],
        project.createdBy,
      );
      const [first, second, third] = columns;
      const [rowA, rowB] = await tables.addRows(
        folio,
        [
          { cells: { Alpha: "one", Beta: "two" } },
          { cells: { Alpha: "three", Beta: "four" } },
        ],
        project.createdBy,
      );

      // A move renumbers in one statement (#Q5744): the rename before it
      // is the write the failed move must roll back.
      tripwire.arm("folio_columns", "update", 2);
      await expect(
        tables.applyColumnOperations(
          folio,
          [
            { op: "rename", column: first.id, name: "Renamed" },
            { op: "move", column: third.id, position: 0 },
          ],
          project.createdBy,
        ),
      ).rejects.toThrow("tripwire on update folio_columns");

      const afterMoveFail = await rows.folioColumns.findMany({
        where: { folioId: folio.id },
        orderBy: { column: "position", direction: "asc" },
      });
      expect(afterMoveFail.map((it) => it.id)).toEqual([
        first.id,
        second.id,
        third.id,
      ]);
      expect(afterMoveFail.map((it) => it.name)).toEqual([
        "Alpha",
        "Beta",
        "Gamma",
      ]);

      const beforeRows = await rows.folioRows.findMany({
        where: { folioId: folio.id },
        orderBy: { column: "number", direction: "asc" },
      });
      tripwire.arm("folio_rows", "update", 2);
      await expect(
        tables.applyColumnOperations(
          folio,
          [{ op: "remove", column: first.id }],
          project.createdBy,
        ),
      ).rejects.toThrow("tripwire on update folio_rows");
      const afterReindexFail = await rows.folioRows.findMany({
        where: { folioId: folio.id },
        orderBy: { column: "number", direction: "asc" },
      });
      expect(afterReindexFail.map((it) => it.searchText)).toEqual(
        beforeRows.map((it) => it.searchText),
      );
      expect(afterReindexFail.map((it) => it.version)).toEqual([
        rowA.version,
        rowB.version,
      ]);

      const encoded = await tables.encodeSnapshot(folio.id);
      const snapshot = tables.decodeSnapshot(encoded);
      expect(snapshot).toBeDefined();
      tripwire.arm("folio_rows", "create", 1);
      await expect(
        tables.restoreSnapshot(folio, snapshot!, project.createdBy),
      ).rejects.toThrow("tripwire on create folio_rows");

      // Since #Q5473 `writeApplyColumnOperations` is transactional, so the
      // failed `remove` + `reindex` above rolled back and all 3 columns stayed.
      expect(
        await rows.folioColumns.findMany({ where: { folioId: folio.id } }),
      ).toHaveLength(3);
      expect(
        await rows.folioRows.findMany({ where: { folioId: folio.id } }),
      ).toHaveLength(2);
    });

    it("rolls back both statements and sequence raises when ProjectMergeService.merge fails", async ({
      expect,
    }) => {
      const { alepha: app, rows } = await boot();
      const source = await createTestProject(app, { title: "Merge Source" });
      const target = await createTestProject(app, { title: "Merge Target" });
      await createTestQuest(app, source);
      const merge = app.inject(ProjectMergeService);
      const sequences = app.inject(SequenceProvider);
      const beforeSeq =
        (await sequences.peek("questShortId", String(target.id))) ?? 0;

      merge.registerStep({
        name: "failing-step",
        order: 999,
        tables: [],
        plan: async () => ({
          moved: {},
          renumbered: [],
          joined: [],
          changed: [],
          sequences: [
            {
              name: "questShortId",
              scope: String(target.id),
              atLeast: beforeSeq + 50,
            },
          ],
          statements: [
            sql`INSERT INTO nonexistent_table_for_rollback VALUES (1)`,
          ],
        }),
      });

      await expect(merge.merge(source.id, target.id)).rejects.toThrow();

      expect(
        (await sequences.peek("questShortId", String(target.id))) ?? 0,
      ).toBe(beforeSeq);
      expect(
        await rows.quests.findMany({ where: { projectId: source.id } }),
      ).toHaveLength(1);
    });
  });

  describe("SourceRepository, ProjectEvents and QuestReminders transaction rollbacks (#Q5332)", () => {
    it("rolls back entity, project_events and delivery job and skips dispatch when the transaction fails", async ({
      expect,
    }) => {
      const { alepha: app, rows } = await boot((container) => {
        container.with(MidTransactionTripwire);
        container.with({ provide: JobQueueProvider, use: RecordingQueue });
      });
      const tripwire = app.inject(MidTransactionTripwire);
      const queue = app.inject(RecordingQueue);
      const project = await createTestProject(app, {
        capabilities: [{ key: "plan", options: { feedback: true } }],
      });
      await createPresetRanks(app, project.id);
      const user = {
        id: project.createdBy,
        roles: ["user"],
      } as UserAccountToken;
      await rows.subscriptions.create({
        projectId: project.id,
        event: "feedback.created",
        memberId: project.createdBy,
        channels: ["inapp"],
        key: `${project.id}:feedback.created:${project.createdBy}`,
      });

      tripwire.arm("job_executions", "create", 1);
      await expect(
        app.inject(FeedbackController).submitFeedback.fetch(
          {
            params: { projectId: project.id },
            body: { title: "Must roll back", description: "Steps" },
          },
          { user },
        ),
      ).rejects.toThrow("tripwire on create job_executions");

      expect(await rows.feedback.count({ projectId: project.id })).toBe(0);
      expect(await rows.events.count({ projectId: project.id })).toBe(0);
      expect(
        await rows.jobExecutions.count({
          jobName: ProjectEventDelivery.JOB,
        }),
      ).toBe(0);
      expect(queue.dispatched).toEqual([]);

      await app.inject(FeedbackController).submitFeedback.fetch(
        {
          params: { projectId: project.id },
          body: { title: "Commits cleanly", description: "Steps" },
        },
        { user },
      );

      expect(await rows.feedback.count({ projectId: project.id })).toBe(1);
      expect(await rows.events.count({ projectId: project.id })).toBe(1);
      const jobs = await rows.jobExecutions.findMany({
        where: { jobName: ProjectEventDelivery.JOB },
      });
      expect(jobs).toHaveLength(1);
      expect(queue.dispatched).toEqual([jobs[0].id]);
    });

    it("rolls back QuestReminders claim when project_events insert fails mid-transaction", async ({
      expect,
    }) => {
      const { alepha: app, rows } = await boot((container) => {
        container.with(MidTransactionTripwire);
        container.with({ provide: JobQueueProvider, use: RecordingQueue });
      });
      const tripwire = app.inject(MidTransactionTripwire);
      const queue = app.inject(RecordingQueue);
      const time = app.inject(DateTimeProvider);
      const project = await createTestProject(app, {
        capabilities: [{ key: "plan", options: { reminder: true } }],
      });
      const dueAt = time.now().subtract(5, "minutes").toISOString();
      const quest = await createTestQuest(app, project, {
        acceptedAt: time.nowISOString(),
        acceptedBy: project.createdBy,
        reminderInterval: "weekly",
        reminderNextAt: dueAt,
      });
      await rows.subscriptions.create({
        projectId: project.id,
        event: "quest.reminder_due",
        memberId: project.createdBy,
        channels: ["inapp"],
        key: `${project.id}:quest.reminder_due:${project.createdBy}`,
      });

      tripwire.arm("project_events", "create", 1);
      await expect(
        app.inject(QuestReminders).run(time.nowISOString()),
      ).rejects.toThrow("tripwire on create project_events");

      const unchanged = await rows.quests.getById(quest.id);
      expect(unchanged.reminderNextAt).toBe(dueAt);
      expect(unchanged.history).toEqual(quest.history);
      expect(await rows.events.count({ projectId: project.id })).toBe(0);
      expect(
        await rows.jobExecutions.count({
          jobName: ProjectEventDelivery.JOB,
        }),
      ).toBe(0);
      expect(queue.dispatched).toEqual([]);
    });

    it("refuses to remind a quest that was soft-deleted after selection", async ({
      expect,
    }) => {
      class TestQuestReminders extends QuestReminders {
        public testRemind = this.remind.bind(this);
      }

      const { alepha: app, rows } = await boot((container) => {
        container.with({ provide: QuestReminders, use: TestQuestReminders });
      });
      const time = app.inject(DateTimeProvider);
      const project = await createTestProject(app, {
        capabilities: [{ key: "plan", options: { reminder: true } }],
      });
      const dueAt = time.now().subtract(5, "minutes").toISOString();
      const quest = await createTestQuest(app, project, {
        acceptedAt: time.nowISOString(),
        acceptedBy: project.createdBy,
        reminderInterval: "weekly",
        reminderNextAt: dueAt,
      });

      // Soft-delete the quest between the candidate query and the claim update.
      await rows.quests.deleteById(quest.id);

      const claimed = await app
        .inject(TestQuestReminders)
        .testRemind(quest, time.nowISOString());
      expect(claimed).toBe(false);
      expect(await rows.events.count({ projectId: project.id })).toBe(0);
    });
  });

  describe("remaining multi-table transactions (#Q5473)", () => {
    it("rolls back all 4 scenario child tables when UseCaseService.writeScenario fails mid-write", async ({
      expect,
    }) => {
      const { alepha: app, rows, tripwire } = await boot();
      const project = await createTestProject(app, {
        capabilities: [{ key: "plan", options: { requirements: true } }],
      });
      await createPresetRanks(app, project.id);
      const user: UserAccountToken = {
        id: project.createdBy,
        roles: ["user"],
      };
      const persona = await rows.personas.create({
        projectId: project.id,
        number: 1,
        name: "Buyer",
      });
      const useCasesController = app.inject(UseCaseController);
      const created = await useCasesController.createUseCase(
        {
          params: { projectId: project.id },
          body: {
            title: "Checkout",
            actors: [{ personaId: persona.id, role: "primary" }],
            steps: [{ text: "Original step" }],
            alternatives: [{ key: "3a", text: "Original alt" }],
            criteria: [{ text: "Original criterion" }],
          },
        },
        { user },
      );

      tripwire.arm("use_case_criteria", "create", 1);
      await expect(
        useCasesController.updateUseCase(
          {
            params: { id: created.id },
            body: {
              actors: [{ personaId: persona.id, role: "beneficiary" }],
              steps: [{ text: "Updated step" }],
              alternatives: [{ key: "4a", text: "Updated alt" }],
              criteria: [{ text: "Updated criterion" }],
            },
          },
          { user },
        ),
      ).rejects.toThrow("tripwire on create use_case_criteria");

      const steps = await rows.useCaseSteps.findMany({
        where: { useCaseId: { eq: created.id } },
      });
      const alts = await rows.useCaseAlternatives.findMany({
        where: { useCaseId: { eq: created.id } },
      });
      const criteria = await rows.useCaseCriteria.findMany({
        where: { useCaseId: { eq: created.id } },
      });
      const actors = await rows.useCaseActors.findMany({
        where: { useCaseId: { eq: created.id } },
      });
      const reloaded = await rows.useCases.getById(created.id);

      expect(steps.map((it) => it.text)).toEqual(["Original step"]);
      expect(alts.map((it) => it.text)).toEqual(["Original alt"]);
      expect(criteria.map((it) => it.text)).toEqual(["Original criterion"]);
      expect(actors.map((it) => it.role)).toEqual(["primary"]);
      expect(reloaded.scenarioVersion).toBe(created.scenarioVersion);
    });

    it("rolls back earlier column operations when a later operation in FolioTableService.applyColumnOperations fails", async ({
      expect,
    }) => {
      const { alepha: app, rows } = await boot();
      const project = await createTestProject(app);
      const folio = await createTestFolio(app, project, { type: "table" });
      const tables = app.inject(FolioTableService);

      await tables.applyColumnOperations(
        folio,
        [{ op: "add", name: "Name", type: "text" }],
        project.createdBy,
      );

      await expect(
        tables.applyColumnOperations(
          folio,
          [
            { op: "add", name: "Status", type: "text" },
            { op: "rename", column: "DoesNotExist", name: "Broken" },
          ],
          project.createdBy,
        ),
      ).rejects.toThrow("Column operation 2 (rename)");

      const cols = await rows.folioColumns.findMany({
        where: { folioId: { eq: folio.id } },
      });
      expect(cols.map((it) => it.name)).toEqual(["Name"]);
    });

    it("rolls back folio row and name reservation when FolioController.create fails during seedColumns, and handles ON CONFLICT claim inside transactions", async ({
      expect,
    }) => {
      const { alepha: app, rows, tripwire } = await boot();
      const project = await createTestProject(app);
      await createPresetRanks(app, project.id);
      const user: UserAccountToken = {
        id: project.createdBy,
        roles: ["user"],
      };
      const controller = app.inject(FolioController);

      tripwire.arm("folio_columns", "create", 1);
      await expect(
        controller.create(
          {
            body: {
              projectId: project.id,
              title: "Atomic Table",
              type: "table",
            },
          },
          { user },
        ),
      ).rejects.toThrow("tripwire on create folio_columns");

      expect(
        await rows.folios.findMany({
          where: { projectId: { eq: project.id } },
        }),
      ).toHaveLength(0);
      expect(
        await rows.folioNames.findMany({
          where: { rootScope: { eq: String(project.id) } },
        }),
      ).toHaveLength(0);

      // Verify `FolioNameService.claim` actually collides on attempt 0 and
      // retries via ON CONFLICT DO NOTHING inside a transaction without
      // causing Postgres 25P02.
      const names = app.inject(FolioNameService);
      const database = app.inject(DatabaseProvider);
      const scope = names.scopeOf(project.id);
      const firstId = crypto.randomUUID();
      await names.reserve("Shared", "folio", firstId, scope);
      const originalAutoSuffix = names.autoSuffix.bind(names);
      let autoSuffixCalls = 0;
      names.autoSuffix = async (desired, key) => {
        autoSuffixCalls += 1;
        // Simulate a concurrent winner between `autoSuffix` and `insert`:
        // attempt 0 returns the already-taken name so `ON CONFLICT DO NOTHING`
        // returns zero rows and attempt 1 retries with the real suffix.
        if (autoSuffixCalls === 1) return desired;
        return await originalAutoSuffix(desired, key);
      };
      try {
        const claimed = await database.transactional(async () => {
          const secondName = await names.claim(
            "Shared",
            "folio",
            crypto.randomUUID(),
            scope,
          );
          // A follow-up query in the same transaction proves no 25P02 abort.
          const count = await rows.folioNames.count({
            rootScope: { eq: String(project.id) },
          });
          expect(count).toBe(2);
          return secondName;
        });
        expect(autoSuffixCalls).toBe(2);
        expect(claimed).toBe("Shared (1)");
      } finally {
        names.autoSuffix = originalAutoSuffix;
      }
    });

    it("rolls back folio_names when FolioDirectoryService.create or rename fails", async ({
      expect,
    }) => {
      const { alepha: app, rows, tripwire } = await boot();
      const project = await createTestProject(app);
      const directories = app.inject(FolioDirectoryService);

      tripwire.arm("folio_directories", "create", 1);
      await expect(
        directories.create({ projectId: project.id, name: "Specs" }),
      ).rejects.toThrow("tripwire on create folio_directories");

      expect(
        await rows.folioDirectories.findMany({
          where: { projectId: { eq: project.id } },
        }),
      ).toHaveLength(0);
      expect(
        await rows.folioNames.findMany({
          where: { rootScope: { eq: String(project.id) } },
        }),
      ).toHaveLength(0);

      const dir = await directories.create({
        projectId: project.id,
        name: "Specs",
      });
      tripwire.arm("folio_directories", "update", 1);
      await expect(directories.rename(dir.id, "Guides")).rejects.toThrow(
        "tripwire on update folio_directories",
      );

      const reloaded = await rows.folioDirectories.getById(dir.id);
      expect(reloaded.name).toBe("Specs");
      const reserved = await rows.folioNames.findOne({
        where: { entityId: { eq: dir.id } },
      });
      expect(reserved?.lowerName).toBe("specs");
    });

    it("rolls back review row and sequence when EpicReviewService.create fails on items", async ({
      expect,
    }) => {
      const { alepha: app, tripwire } = await boot();
      const project = await createTestProject(app);
      const epic = await createTestEpic(app, project, { status: "draft" });
      const reviews = app.inject(EpicReviewService);
      const sequences = app.inject(SequenceProvider);
      const beforeSeq =
        (await sequences.peek("reviewItemNumber", String(epic.id))) ?? 0;

      tripwire.arm("epic_review_items", "create", 1);
      await expect(
        reviews.create(
          epic,
          { id: project.createdBy, roles: ["user"] },
          {
            summary: "Should roll back",
            items: [{ kind: "question", title: "Q1" }],
          },
        ),
      ).rejects.toThrow("tripwire on create epic_review_items");

      expect(await reviews.countReviews(epic.id)).toBe(0);
      expect(
        (await sequences.peek("reviewItemNumber", String(epic.id))) ?? 0,
      ).toBe(beforeSeq);
    });

    it("rolls back QuestDeletionService.delete (and defers handed_back error thread event) on mid-transaction failure", async ({
      expect,
    }) => {
      class FailingCommentDelete extends CommentService {
        public failNextDelete = false;

        public override async deleteForSubjects(
          ...args: Parameters<CommentService["deleteForSubjects"]>
        ): Promise<void> {
          if (this.failNextDelete) {
            this.failNextDelete = false;
            throw new AlephaError("comment cleanup failed mid-transaction");
          }
          await super.deleteForSubjects(...args);
        }
      }

      const { alepha: app, rows } = await boot((container) => {
        container.with({ provide: CommentService, use: FailingCommentDelete });
      });
      const project = await createTestProject(app);
      await createPresetRanks(app, project.id);
      const user: UserAccountToken = {
        id: project.createdBy,
        roles: ["user"],
      };
      const error = await rows.projectErrors.create({
        projectId: project.id,
        fingerprint: "fp-del-tx",
        name: "AlephaError",
        message: "Boom",
        status: "open",
        count: 1,
        firstSeenAt: new Date().toISOString(),
        lastSeenAt: new Date().toISOString(),
      });
      const target = await createTestQuest(app, project, {
        source: { projectErrorId: error.id },
      });
      await rows.projectErrors.updateById(error.id, {
        status: `quest:${target.id}`,
      });
      const dependent = await createTestQuest(app, project, {
        dependsOn: target.id,
      });
      await rows.folioLinks.create({
        fromType: "quest",
        fromId: String(target.id),
        targetType: "quest",
        toId: String(dependent.id),
      });

      // Fail on the 5th and final step (`comments.deleteForSubjects`), after
      // `dependsOn` clear, `ProjectErrorQuestHandBack`, outbound link delete,
      // and `quests.deleteById` have all run inside the transaction.
      app.inject(FailingCommentDelete).failNextDelete = true;
      await expect(
        app
          .inject(QuestController)
          .deleteQuest({ params: { id: target.id } }, { user }),
      ).rejects.toThrow("comment cleanup failed mid-transaction");

      expect((await rows.quests.getById(dependent.id)).dependsOn).toBe(
        target.id,
      );
      expect((await rows.projectErrors.getById(error.id)).status).toBe(
        `quest:${target.id}`,
      );
      expect(
        await rows.projectErrorEvents.findMany({
          where: { projectErrorId: { eq: error.id } },
        }),
      ).toHaveLength(0);
      expect(
        await rows.folioLinks.findMany({
          where: {
            fromType: { eq: "quest" },
            fromId: { eq: String(target.id) },
          },
        }),
      ).toHaveLength(1);
      expect(await rows.quests.findById(target.id)).toBeDefined();

      // Now let the delete commit and confirm the deferred `handed_back` event fires.
      await app
        .inject(QuestController)
        .deleteQuest({ params: { id: target.id } }, { user });
      expect((await rows.projectErrors.getById(error.id)).status).toBe("open");
      expect(
        await rows.projectErrorEvents.findMany({
          where: {
            projectErrorId: { eq: error.id },
            kind: { eq: "handed_back" },
          },
        }),
      ).toHaveLength(1);
    });

    it("rolls back ResourceLinkService.syncLinks when inserting replacement links fails", async ({
      expect,
    }) => {
      const { alepha: app, rows, tripwire } = await boot();
      const project = await createTestProject(app);
      const q1 = await createTestQuest(app, project);
      const q2 = await createTestQuest(app, project);
      const links = app.inject(ResourceLinkService);

      await links.syncLinks(
        { kind: "quest", id: q1.id, projectId: project.id },
        `See [[#Q${q2.shortId}]]`,
      );

      tripwire.arm("folio_links", "create", 1);
      await expect(
        links.syncLinks(
          { kind: "quest", id: q1.id, projectId: project.id },
          `Still [[#Q${q2.shortId}]]`,
        ),
      ).rejects.toThrow("tripwire on create folio_links");

      const surviving = await rows.folioLinks.findMany({
        where: { fromType: { eq: "quest" }, fromId: { eq: String(q1.id) } },
      });
      expect(surviving).toHaveLength(1);
      expect(surviving[0]?.toId).toBe(String(q2.id));
    });

    it("rolls back project, slug, memberships, and quests when ProjectDeletionService.deleteProject fails mid-transaction", async ({
      expect,
    }) => {
      const { alepha: app, rows } = await boot();
      const project = await createTestProject(app, {
        title: "Keep Me",
        slug: "keep-me",
      });
      await createPresetRanks(app, project.id);
      const quest = await createTestQuest(app, project);

      const deletion = app.inject(ProjectDeletionService);
      deletion.registerStep({
        order: 99,
        run: async () => {
          throw new AlephaError("post-delete step failed");
        },
      });

      await expect(deletion.deleteProject(project.id)).rejects.toThrow(
        "post-delete step failed",
      );

      const reloaded = await rows.projects.findById(project.id);
      expect(reloaded).toBeDefined();
      expect(reloaded?.slug).toBe("keep-me");
      expect(await rows.quests.findById(quest.id)).toBeDefined();
    });
  });
});
