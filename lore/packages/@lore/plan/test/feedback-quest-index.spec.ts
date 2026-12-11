import { ProjectController } from "@lore/core/api";
import { Alepha, z } from "alepha";
import { AdminUserController, AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import {
  LogDestinationProvider,
  MemoryDestinationProvider,
} from "alepha/logger";
import { AlephaOrm, DatabaseProvider, sql } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { AlephaFake, FakeProvider } from "alepha/testing/faker";
import { describe, it } from "vitest";

import {
  FeedbackController,
  LorePlanApi,
  QuestController,
} from "../src/api/index.ts";

/**
 * `alepha test --dialect postgres` moves this suite onto Postgres.
 */
const onPostgres = process.env.DATABASE_TEST_DIALECT === "postgres";

/**
 * That `quests_feedback_id_idx` is the index `FeedbackController.listFeedback`
 * uses when loading `linkedQuests` (#Q4981).
 *
 * Without an index on `quests.feedback_id`, `RqbExecutor` compiles the
 * `linkedQuests` relation into a `CORRELATED SCALAR SUBQUERY` that performs a
 * full `SCAN` of `quests` for every feedback row on the page. Reading the
 * driver's own trace statement proves SQLite actually chooses
 * `quests_feedback_id_idx` for the emitted SQL (including verifying that the
 * partial-index predicate `feedback_id IS NOT NULL` is satisfied by the
 * subquery's `feedback_id = feedback.id` join).
 */
describe("The feedback linked-quests index", () => {
  // SQLite only on purpose: it reads EXPLAIN QUERY PLAN.
  it.skipIf(onPostgres)(
    "is used by listFeedback instead of scanning quests",
    async ({ expect }) => {
      const alepha = Alepha.create({
        env: { LOG_LEVEL: "trace", SERVER_PORT: 0, DATABASE_URL: ":memory:" },
      }).with({
        provide: LogDestinationProvider,
        use: MemoryDestinationProvider,
      });
      alepha.with(AlephaOrm);
      alepha.with(AlephaServer);
      alepha.with(AlephaSecurity);
      alepha.with(AlephaEmail);
      alepha.with(AlephaApiUsers);
      alepha.with(AlephaFake);
      alepha.with(LorePlanApi);
      await alepha.start();

      try {
        const logs = alepha.inject(MemoryDestinationProvider);
        const admins = alepha.inject(AdminUserController);
        const projectApi = alepha.inject(ProjectController);
        const feedbackApi = alepha.inject(FeedbackController);
        const questApi = alepha.inject(QuestController);
        const database = alepha.inject(DatabaseProvider);
        const fake = alepha.inject(FakeProvider);

        const created = await admins.createUser.fetch(
          {
            body: {
              ...fake.generate(
                z.object({ username: z.string(), email: z.email() }),
              ),
              roles: ["user"],
            },
          },
          { user: { id: crypto.randomUUID(), roles: ["admin"] } },
        );
        const user = { id: created.data.id, roles: created.data.roles };

        const project = await projectApi.createProject.fetch(
          {
            body: {
              title: "Feedback Index Test",
              capabilities: [
                { key: "plan" as const, options: { feedback: true } },
              ],
            },
          },
          { user },
        );
        const projectId = project.data.id;

        const fb = await feedbackApi.submitFeedback.fetch(
          {
            params: { projectId },
            body: { title: "Slow feedback page", description: "Needs index" },
          },
          { user },
        );
        await feedbackApi.acceptFeedback.fetch(
          {
            params: { projectId, feedbackId: fb.data.id },
          },
          { user },
        );

        await questApi.createQuest.fetch(
          {
            body: {
              projectId,
              title: "Linked quest",
              area: "general",
              priority: "medium",
              feedbackId: fb.data.id,
            },
          },
          { user },
        );
        for (let i = 0; i < 10; i++) {
          await questApi.createQuest.fetch(
            {
              body: {
                projectId,
                title: `Unlinked quest ${i}`,
                area: "general",
                priority: "medium",
              },
            },
            { user },
          );
        }

        const before = logs.logs.length;
        const listed = await feedbackApi.listFeedback.fetch(
          { params: { projectId }, query: { status: "all" } },
          { user },
        );
        expect(listed.data.items).toHaveLength(1);
        expect(listed.data.items[0].linkedQuests).toHaveLength(1);

        const feedbackStatements = logs.logs
          .slice(before)
          .filter(
            (entry) =>
              entry.level === "TRACE" &&
              /^\s*select/i.test(String(entry.message)) &&
              String(entry.message).includes('from "feedback"') &&
              String(entry.message).includes('"quests"'),
          )
          .map((entry) => String(entry.message));

        expect(feedbackStatements).toHaveLength(1);

        const plan = await database.run(
          sql.raw(
            `EXPLAIN QUERY PLAN ${feedbackStatements[0].replace(/\?/g, "1")}`,
          ),
          z.object({ detail: z.string() }),
        );
        const detail = plan.map((row) => row.detail).join("\n");

        expect(detail).toContain("quests_feedback_id_idx");
        expect(detail).not.toMatch(/\bSCAN\s+(?:q|quests)\b/i);
      } finally {
        await alepha.stop();
      }
    },
    120_000,
  );
});
