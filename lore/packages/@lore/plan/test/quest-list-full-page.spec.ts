import { ProjectController } from "@lore/core/api";
import { Alepha } from "alepha";
import { AlephaApiUsers, UserService } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { AlephaMcp } from "alepha/mcp";
import { AlephaOrm, DatabaseProvider, NodeSqliteProvider } from "alepha/orm";
import { AlephaSecurity, currentUserAtom } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { AlephaFake } from "alepha/testing/faker";
import { describe, expect, it } from "vitest";

import { LorePlanApi } from "../src/api/index.ts";
import { LorePlanMcp, QuestTools } from "../src/mcp/index.ts";

/**
 * SQLite refusing a statement that binds more than 100 values, as D1 does:
 * in-memory SQLite's own ceiling is far above it, so without this a
 * 101-parameter statement runs here and fails only in production.
 */
class D1CeilingProvider extends NodeSqliteProvider {
  public override readonly maxBoundParameters = 100;

  protected override initDrizzle(): void {
    const database = this.sqlite as unknown as {
      prepare: (text: string) => unknown;
    };
    const prepare = database.prepare.bind(database);
    database.prepare = (text: string) => {
      const bound = text.split("?").length - 1;
      if (bound > this.maxBoundParameters) {
        throw new Error(`too many SQL variables (${bound})`);
      }
      return prepare(text);
    };
    super.initDrizzle();
  }
}

const setup = async () => {
  const alepha = Alepha.create({
    env: { LOG_LEVEL: "error", SERVER_PORT: 0, DATABASE_URL: ":memory:" },
  });
  alepha.with({ provide: DatabaseProvider, use: D1CeilingProvider });
  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with(AlephaFake);
  alepha.with(AlephaMcp);
  alepha.with(LorePlanApi);
  alepha.with(LorePlanMcp);

  const questTools = alepha.inject(QuestTools);
  const projectApi = alepha.inject(ProjectController);
  const users = alepha.inject(UserService);
  await alepha.start();

  const owner = await users.createUser({ username: "owner" });
  const call = (tool: any, params: Record<string, unknown>) =>
    alepha.context.run(() => {
      alepha.store.set(currentUserAtom, { id: owner.id, roles: ["user"] });
      return tool.execute(params);
    });
  const project = await call(
    { execute: () => projectApi.createProject({ body: { title: "Full" } }) },
    {},
  );

  return { alepha, questTools, project, call };
};

/**
 * The Postgres lane runs this file against Postgres, where the SQLite
 * stand-in for D1 refuses the lane's DATABASE_URL (#Q4829).
 */
const onPostgres = process.env.DATABASE_TEST_DIALECT === "postgres";

describe.skipIf(onPostgres)(
  "quest_list on a full page of 100 quests (#Q4634)",
  () => {
    it("answers 100 rows with their comment stats under D1's 100 bound parameters", async () => {
      const { alepha, questTools, project, call } = await setup();
      try {
        const ids: number[] = [];
        for (let i = 1; i <= 101; i++) {
          const quest = await call(questTools.quest_create, {
            project: project.id,
            title: `Quest ${i}`,
            description: "x",
            area: "core",
            priority: "medium",
          });
          ids.push(quest.id);
        }
        // One comment on the first quest and two on the last of the page, so
        // both chunks of the stats read carry a row.
        await call(questTools.quest_comment_add, { id: ids[0], body: "one" });
        await call(questTools.quest_comment_add, { id: ids[100], body: "a" });
        await call(questTools.quest_comment_add, { id: ids[100], body: "b" });

        const page = await call(questTools.quest_list, {
          project: project.id,
          limit: 100,
        });

        expect(page.quests).toHaveLength(100);
        expect(page.total).toBe(101);
        expect(page.hasMore).toBe(true);
        const byId = new Map<number, any>(
          page.quests.map((q: any) => [q.id, q]),
        );
        // Newest-updated first: the last quest commented heads the page.
        expect(byId.get(ids[100])?.commentCount).toBe(2);
        expect(byId.get(ids[100])?.lastCommentAt).toBeTruthy();
        const total = (rows: any[]) =>
          rows.reduce((sum, q) => sum + q.commentCount, 0);
        const last = await call(questTools.quest_list, {
          project: project.id,
          limit: 100,
          offset: 100,
        });
        expect(total(page.quests) + total(last.quests)).toBe(3);

        // The full detail reads the same page under the same ceiling.
        const full = await call(questTools.quest_list, {
          project: project.id,
          limit: 100,
          offset: 1,
          detail: "full",
        });
        expect(full.quests).toHaveLength(100);
      } finally {
        await alepha.stop();
      }
    }, 60_000);
  },
);
