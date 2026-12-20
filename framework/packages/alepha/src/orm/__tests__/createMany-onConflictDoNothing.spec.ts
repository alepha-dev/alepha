import { Alepha, z } from "alepha";
import { $entity, $repository, db } from "alepha/orm";
import { describe, it } from "vitest";

/**
 * `createMany(values, { onConflictDoNothing: true })` skips the rows that
 * collide with a unique key, leaves the stored ones untouched, and returns
 * only what it inserted (#Q5783).
 */
const answer = $entity({
  name: "conflict_answers",
  schema: z.object({
    id: db.primaryKey(z.integer()),
    head: z.text(),
    sha: z.text(),
    ancestor: z.boolean(),
  }),
  indexes: [{ columns: ["head", "sha"], unique: true }],
});

class App {
  answers = $repository(answer);
}

describe("createMany onConflictDoNothing", () => {
  it("skips colliding rows in every batch and returns only the inserted ones", async ({
    expect,
  }) => {
    const alepha = Alepha.create({
      env: { DATABASE_URL: "sqlite://:memory:", LOG_LEVEL: "error" },
    }).with(App);
    const app = alepha.inject(App);
    await alepha.start();

    await app.answers.create({ head: "h", sha: "s3", ancestor: true });

    const input = Array.from({ length: 7 }, (_, i) => ({
      head: "h",
      sha: `s${i}`,
      ancestor: false,
    }));
    const created = await app.answers.createMany(input, {
      batchSize: 3,
      onConflictDoNothing: true,
    });

    expect(created.map((row) => row.sha)).toEqual([
      "s0",
      "s1",
      "s2",
      "s4",
      "s5",
      "s6",
    ]);
    // The stored answer was left as it was.
    const kept = await app.answers.findOne({ where: { sha: { eq: "s3" } } });
    expect(kept?.ancestor).toBe(true);
    expect(await app.answers.count()).toBe(7);

    // Without the option, a collision still fails the insert.
    await expect(
      app.answers.createMany([{ head: "h", sha: "s0", ancestor: true }]),
    ).rejects.toThrow();

    await alepha.stop();
  });
});
