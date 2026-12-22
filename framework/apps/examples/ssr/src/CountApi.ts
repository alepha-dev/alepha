import { z } from "alepha";
import { $entity, $repository, db, sql } from "alepha/orm";
import { $action } from "alepha/server";

const viewEntity = $entity({
  name: "views",
  schema: z.object({
    id: db.primaryKey(z.integer()),
    name: z.text(),
    count: z.integer(),
  }),
  indexes: [
    {
      name: "name_idx",
      columns: ["name"],
      unique: true,
    },
  ],
});

export class CountApi {
  views = $repository(viewEntity);
  inc = $action({
    method: "POST",
    path: "/inc",
    schema: {
      body: z.object({
        // Whose count: each name on the page has its own.
        name: z.text(),
      }),
      response: z.object({
        count: z.integer(),
      }),
    },
    handler: async ({ body }) => {
      return await this.views.upsert(
        { name: body.name, count: 1 },
        {
          target: ["name"],
          set: {
            count: sql`${this.views.table.count} + 1`,
          },
        },
      );
    },
  });
}
