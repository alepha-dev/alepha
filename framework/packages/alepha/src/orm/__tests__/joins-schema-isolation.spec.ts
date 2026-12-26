import { Alepha, z } from "alepha";
import { AlephaOrmTestPostgres } from "alepha/orm";
import { $action, AlephaServer, ServerProvider } from "alepha/server";
import { sql } from "drizzle-orm";
import { describe, it } from "vitest";

import { $entity, $repository, db } from "../core/index.ts";

/**
 * An entity's schema is shared by the whole process: a response schema is
 * often `z.array(entity.schema)`. A read with a `with` join must not write the
 * joined table into it, or the response carries the joined row.
 *
 * Every row is seeded with raw SQL: a row created through the repository
 * compiles the entity's schema first, which hid the leak.
 */

const dialects: Array<[string, () => Alepha]> = [
  [
    "sqlite",
    () => Alepha.create({ env: { DATABASE_URL: "sqlite://:memory:" } }),
  ],
  ["postgres", () => Alepha.create().with(AlephaOrmTestPostgres)],
];

for (const [dialect, create] of dialects) {
  /**
   * Entities of its own for each test, so none has been used before.
   */
  const boot = async () => {
    const cities = $entity({
      name: "join_isolation_cities",
      schema: z.object({
        id: db.primaryKey(z.integer()),
        name: z.text(),
      }),
    });
    const people = $entity({
      name: "join_isolation_people",
      schema: z.object({
        id: db.primaryKey(z.integer()),
        name: z.text(),
        email: z.text(),
        cityId: db.ref(z.integer(), () => cities.cols.id),
      }),
    });
    const posts = $entity({
      name: "join_isolation_posts",
      schema: z.object({
        id: db.primaryKey(z.integer()),
        title: z.text(),
        authorId: db.ref(z.integer(), () => people.cols.id),
      }),
    });

    class App {
      cities = $repository(cities);
      people = $repository(people);
      posts = $repository(posts);

      list = $action({
        method: "GET",
        path: "/posts",
        schema: { response: z.array(posts.schema) },
        handler: () => this.findJoined(),
      });

      findJoined() {
        return this.posts.findMany({
          with: { author: { join: people, on: ["authorId", people.cols.id] } },
        });
      }

      findNested() {
        return this.posts.findMany({
          with: {
            author: {
              join: people,
              on: ["authorId", people.cols.id],
              with: { city: { join: cities, on: ["cityId", cities.cols.id] } },
            },
          },
        });
      }

      findShadowed() {
        return this.posts.findMany({
          with: { title: { join: people, on: ["authorId", people.cols.id] } },
        });
      }
    }

    const alepha = create().with(AlephaServer);
    const app = alepha.inject(App);
    await alepha.start();
    await app.cities.query(
      sql`INSERT INTO ${app.cities.table} (name) VALUES ('Lyon')`,
    );
    await app.people.query(
      sql`INSERT INTO ${app.people.table} (name, email, city_id) VALUES ('a', 'secret@example.com', 1)`,
    );
    await app.posts.query(
      sql`INSERT INTO ${app.posts.table} (title, author_id) VALUES ('t', 1)`,
    );

    const keys = () => ({
      cities: Object.keys(cities.schema.shape),
      people: Object.keys(people.schema.shape),
      posts: Object.keys(posts.schema.shape),
    });
    return { alepha, app, keys };
  };

  describe(`joins leave the entity schemas alone (${dialect})`, () => {
    it("should keep the keys of the entity's schema after a join", async ({
      expect,
    }) => {
      const { app, keys } = await boot();
      const before = keys();

      const rows = await app.findJoined();

      expect(rows[0].author?.email).toBe("secret@example.com");
      expect(keys()).toEqual(before);
    });

    it("should keep the keys of every schema of a nested join", async ({
      expect,
    }) => {
      const { app, keys } = await boot();
      const before = keys();

      const rows = await app.findNested();

      expect(rows[0].author?.city?.name).toBe("Lyon");
      expect(keys()).toEqual(before);
    });

    it("should not send the joined row through the entity's schema", async ({
      expect,
    }) => {
      const { alepha, app } = await boot();
      const { hostname } = alepha.inject(ServerProvider);

      const response = await fetch(`${hostname}${app.list.route.path}`);

      expect(await response.json()).toEqual([
        { id: 1, title: "t", authorId: 1 },
      ]);
    });

    it("should still read a join named like a column", async ({ expect }) => {
      const { app, keys } = await boot();
      const before = keys();

      const rows = await app.findShadowed();

      expect(rows[0].title).toMatchObject({ email: "secret@example.com" });
      expect(keys()).toEqual(before);
    });
  });
}
