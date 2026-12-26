import { HomeController, ProjectController } from "@lore/core/api";
import { Alepha, z } from "alepha";
import { AdminUserController, AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import {
  LogDestinationProvider,
  MemoryDestinationProvider,
} from "alepha/logger";
import { AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { AlephaFake, FakeProvider } from "alepha/testing/faker";
import { describe, it } from "vitest";

import { bootLore } from "./fixtures/bootLore.ts";

/**
 * How many SQL statements Home costs, and that the number does not grow with
 * the number of projects.
 *
 * On D1 every statement is a network round trip from the Worker, so a read
 * per project (an N+1) turns a page of forty projects into forty-odd calls.
 * Home's two requests are written as grouped reads over the whole project
 * list instead, and this pins that: the same count for 3 projects and for 8.
 *
 * The budget is pinned too, so adding a statement is a decision rather than
 * an accident: raise the number here in the same change, and say why.
 *
 * Statements are counted off the SQLite driver's trace log, which every
 * query passes through, raw `database.run` SQL included, and only those
 * logged under the measured request's own context.
 */
const BUDGET = {
  // Projects; areas; open quests; capabilities;
  // ownership (members + projects); last activity. The last one was 7 -> 8:
  // the list is ordered by last activity, and reading it only on the board
  // painted the first frame in `updatedAt` order and reshuffled it a second
  // later. One seek per project inside ONE statement, the board's own read.
  // 8 -> 9 for the dock (#E139): its row is read with the overview. Creating
  // a project already seeded it (#Q3435), so no insert is counted here.
  // 9 -> 8 when the open count stopped reading the draft epics first
  // (#Q4374): a draft is a column of the quest's own row.
  // 8 -> 10 for the reader's rank (#Q6407), as on the board below: the
  // project list counted quests and areas for a rank that reads neither.
  getHomeOverview: 10,
  // Projects; last activity; open epics, errors and feedback in one
  // statement. It was 5 while the Recent activity panel existed - its own
  // read, plus one more for actor names whenever that feed had any - and the
  // panel was deleted in #E64. It was 4 until #E65 moved momentum onto the
  // `project_activity` `$analytics` dataset: that read issues no SQL here
  // (the bound backend in test mode is `MemoryAnalyticsProvider`) and none on
  // production either, where the hot tier is Analytics Engine. What it cost
  // was never the statement anyway - it was the 13,428 audit rows that one
  // statement had to read. 3 -> 5 for the reader's rank (#Q3794): the
  // counts of errors and feedback are zeroed for a rank that does not read
  // them, which takes the reader's membership rows and those projects' rank
  // definitions, one statement each for the whole list. 5 -> 6 for the
  // running jobs (#Q6105): one read of the jobs running in those projects.
  // 6 -> 5 once the overview, read first here as on the page, asks for the
  // same rank definitions (#Q6407): they are cached for 30 seconds.
  getHomeBoard: 5,
};

const adminUser = { id: crypto.randomUUID(), roles: ["admin"] };

const statementsFor = async (projectCount: number) => {
  const alepha = Alepha.create({
    env: { LOG_LEVEL: "trace", SERVER_PORT: 0, DATABASE_URL: ":memory:" },
  }).with({ provide: LogDestinationProvider, use: MemoryDestinationProvider });
  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with(AlephaFake);
  bootLore(alepha);
  await alepha.start();

  const logs = alepha.inject(MemoryDestinationProvider);
  const admins = alepha.inject(AdminUserController);
  const projectApi = alepha.inject(ProjectController);
  const homeApi = alepha.inject(HomeController);
  const fake = alepha.inject(FakeProvider);

  const created = await admins.createUser.fetch(
    {
      body: {
        ...fake.generate(z.object({ username: z.string(), email: z.email() })),
        roles: ["user"],
      },
    },
    { user: adminUser },
  );
  const user = { id: created.data.id, roles: created.data.roles };
  for (let i = 0; i < projectCount; i++) {
    // Letters, not numbers: a title that slugs to `project-0` is reserved.
    await projectApi.createProject.fetch(
      { body: { title: `Garden ${String.fromCharCode(97 + i)}` } },
      { user },
    );
  }

  // Counted by the request's own context, not by a window of time
  // (#Q5132): anything else that runs meanwhile (a cron, a deferred job or
  // event handler left over from creating the projects) logs under its own
  // context, and once landed 12 extra statements inside the window. The
  // server takes the context id from `x-request-id`.
  const count = async (
    call: (headers: Record<string, string>) => Promise<unknown>,
  ) => {
    const context = crypto.randomUUID();
    await call({ "x-request-id": context });
    return logs.logs.filter(
      (entry) =>
        entry.level === "TRACE" &&
        entry.context === context &&
        /^\s*(select|insert|update|delete|with)\b/i.test(entry.message),
    ).length;
  };

  const result = {
    getHomeOverview: await count((headers) =>
      projectApi.getHomeOverview.fetch({ headers }, { user }),
    ),
    getHomeBoard: await count((headers) =>
      homeApi.getHomeBoard.fetch({ headers }, { user }),
    ),
  };
  await alepha.stop();
  return result;
};

describe("Home's query budget", () => {
  it("runs the same statements for 3 projects as for 8", async ({ expect }) => {
    const few = await statementsFor(3);
    const many = await statementsFor(8);

    expect(many).toEqual(few);
  });

  it("stays within its pinned budget", async ({ expect }) => {
    expect(await statementsFor(3)).toEqual(BUDGET);
  });
});
