import {
  ProjectController,
  projectEvents,
  type PullRequestChange,
} from "@lore/core/api";
import {
  $hook,
  Alepha,
  RuntimeRulesProvider,
  RuntimeViolationRecorder,
} from "alepha";
import { AlephaApiUsers, UserService } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import {
  AlephaSecurity,
  ResourceGateMemoProvider,
  currentUserAtom,
} from "alepha/security";
import { AlephaServer } from "alepha/server";
import { AlephaFake } from "alepha/testing/faker";
import { afterEach, beforeEach, describe, it } from "vitest";

import { epics } from "../src/api/entities/epics.ts";
import { quests } from "../src/api/entities/quests.ts";
import {
  EpicController,
  LorePlanApi,
  QuestController,
} from "../src/api/index.ts";
import { PlanGitHubTrail } from "../src/api/services/PlanGitHubTrail.ts";
import { WorkTestEntities } from "../src/testing/index.ts";

class TestPlanGitHubTrail extends PlanGitHubTrail {
  public runPullRequest(change: PullRequestChange): Promise<void> {
    return this.pullRequest(change);
  }
}

class EventReadCounter {
  public projectEventsReads = 0;

  protected readonly onRead = $hook({
    on: "repository:read:after",
    handler: (event) => {
      if (event.tableName === "project_events") {
        this.projectEventsReads += 1;
      }
    },
  });
}

class TestRepos {
  public readonly quests = $repository(quests);
  public readonly epics = $repository(epics);
  public readonly events = $repository(projectEvents);
}

/**
 * `PlanGitHubTrail.pullRequest` and `WorkEventSources.addPullRequest` (#Q5392):
 * attaching a single PR that names >10 quests and epics checks `project_events`
 * at most once (narrowed by `subjectId`) and emits `pull_request.added` once,
 * breaking no `db.repeated-query` runtime rule.
 */
describe("PlanGitHubTrail.pullRequest", () => {
  let alepha: Alepha;
  let owner: { id: string; roles: string[] };

  beforeEach(async () => {
    alepha = Alepha.create({
      env: { LOG_LEVEL: "error", SERVER_PORT: 0, DATABASE_URL: ":memory:" },
    });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    alepha.with(AlephaFake);
    alepha.with({ provide: PlanGitHubTrail, use: TestPlanGitHubTrail });
    alepha.with(LorePlanApi);
    alepha.inject(WorkTestEntities);
    alepha.inject(TestRepos);
    alepha.inject(EventReadCounter);
    alepha.inject(RuntimeViolationRecorder);
    await alepha.start();

    const created = await alepha
      .inject(UserService)
      .createUser({ username: "trail-owner" });
    owner = { id: created.id, roles: ["user"] };
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const asOwner = <R>(fn: () => R): R =>
    alepha.context.run(() => {
      alepha.store.set(currentUserAtom, owner);
      alepha.context.set(
        ResourceGateMemoProvider.KEY,
        new Map<string, Promise<unknown>>(),
      );
      return fn();
    });

  const makeChange = (
    projectId: number,
    number: number,
    title: string,
    opts: { silent?: boolean; body?: string } = {},
  ): PullRequestChange => ({
    event: "pull_request",
    action: "opened",
    body: opts.body,
    silent: opts.silent,
    connection: {
      id: crypto.randomUUID(),
      projectId,
      fullPath: "acme/web",
      defaultBranch: "main",
      codeProvider: "github",
    } as never,
    row: {
      id: crypto.randomUUID(),
      projectId,
      repository: "acme/web",
      number,
      title,
      url: `https://github.com/acme/web/pull/${number}`,
      headRef: "lore/land",
      baseRef: "main",
      state: "open",
      draft: false,
      authorAssociation: "MEMBER",
    } as never,
  });

  it("checks project_events once and emits pull_request.added once for >10 referenced quests and epics", async ({
    expect,
  }) => {
    const project = await asOwner(() =>
      alepha.inject(ProjectController).createProject({
        body: { title: "Trail Scale", capabilities: [{ key: "plan" }] },
      }),
    );
    const questController = alepha.inject(QuestController);
    const epicController = alepha.inject(EpicController);

    const questShortIds: number[] = [];
    for (let i = 0; i < 9; i += 1) {
      const q = await asOwner(() =>
        questController.createQuest({
          body: {
            projectId: project.id,
            title: `Quest ${i + 1}`,
            description: "",
            area: "core",
            priority: "medium",
            objectives: [],
            attachments: [],
          },
        }),
      );
      questShortIds.push(q.shortId);
    }

    const epicNumbers: number[] = [];
    for (let i = 0; i < 3; i += 1) {
      const e = await asOwner(() =>
        epicController.createEpic({
          params: { projectId: project.id },
          body: {
            title: `Epic ${i + 1}`,
          },
        }),
      );
      epicNumbers.push(e.number);
    }

    const repos = alepha.inject(TestRepos);
    // Seed an unrelated `pull_request.added` event for another PR number so
    // `recorded()` proves it filters by `subjectId`.
    await repos.events.create({
      projectId: project.id,
      name: "pull_request.added",
      subjectKind: "pull_request",
      subjectId: "999",
      fields: {
        pull_request_url: "https://github.com/acme/web/pull/999",
        number: 999,
      },
      occurredAt: "2026-12-01T00:00:00.000Z",
    });

    const trail = alepha.inject(PlanGitHubTrail) as TestPlanGitHubTrail;
    const counter = alepha.inject(EventReadCounter);
    const violations = alepha.inject(RuntimeViolationRecorder);
    const rules = alepha.inject(RuntimeRulesProvider);

    const body = [
      ...questShortIds.map((n) => `#Q${n}`),
      ...epicNumbers.map((n) => `#E${n}`),
    ].join(" ");

    counter.projectEventsReads = 0;
    violations.clear();

    await rules.runUnit(
      { kind: "job", route: "github.sweep-deliveries" },
      async () => {
        await trail.runPullRequest(
          makeChange(project.id, 649, "Land batch", { body }),
        );
      },
    );

    violations.expectNone();
    expect(counter.projectEventsReads).toBe(1);

    const addedEvents = await repos.events.findMany({
      where: {
        projectId: { eq: project.id },
        name: { eq: "pull_request.added" },
        subjectId: { eq: "649" },
      },
    });
    expect(addedEvents).toHaveLength(1);

    const updatedQuests = await repos.quests.findMany({
      where: { projectId: { eq: project.id } },
    });
    expect(updatedQuests).toHaveLength(9);
    for (const q of updatedQuests) {
      expect(q.pullRequests?.map((it) => it.number)).toEqual([649]);
    }

    const updatedEpics = await repos.epics.findMany({
      where: { projectId: { eq: project.id } },
    });
    expect(updatedEpics).toHaveLength(3);
    for (const e of updatedEpics) {
      expect(e.pullRequests?.map((it) => it.number)).toEqual([649]);
    }

    // A silent backfill skips `project_events` reads altogether.
    const extraQuest = await asOwner(() =>
      questController.createQuest({
        body: {
          projectId: project.id,
          title: "Silent Quest",
          description: "",
          area: "core",
          priority: "low",
          objectives: [],
          attachments: [],
        },
      }),
    );
    counter.projectEventsReads = 0;
    await trail.runPullRequest(
      makeChange(project.id, 650, `Backfill #Q${extraQuest.shortId}`, {
        silent: true,
      }),
    );
    expect(counter.projectEventsReads).toBe(0);
    const silentEvents = await repos.events.findMany({
      where: {
        projectId: { eq: project.id },
        name: { eq: "pull_request.added" },
        subjectId: { eq: "650" },
      },
    });
    expect(silentEvents).toHaveLength(0);
  });
});
