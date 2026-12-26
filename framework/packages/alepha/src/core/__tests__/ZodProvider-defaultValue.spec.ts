import { describe, it } from "vitest";

import { db } from "../../orm/core/index.ts";
import { z } from "../providers/ZodProvider.ts";

/**
 * `defaultValue` answers "what value does this schema stand in with". Two
 * sources: the ORM writes a column's value on the schema's definition, and zod
 * carries one in a `ZodDefault` wrapper.
 *
 * The trap is that zod 4 installs its own `.default()` METHOD as an own
 * property the first time that method is called on a schema, so an own
 * `default` property says nothing about a default value.
 */
describe("z.schema.defaultValue", () => {
  it("reports no default for a plain schema", ({ expect }) => {
    expect(z.schema.defaultValue(z.enum(["day", "week", "month"]))).toBe(
      undefined,
    );
  });

  it("reads a zod default", ({ expect }) => {
    expect(z.schema.defaultValue(z.text().default("hello"))).toBe("hello");
  });

  it("peels optional and nullable to find a zod default", ({ expect }) => {
    expect(z.schema.defaultValue(z.text().default("hello").optional())).toBe(
      "hello",
    );
  });

  it("reads the value the ORM gave a column, through what is chained after", ({
    expect,
  }) => {
    const column = db.default(z.text(), "attached");

    expect(z.schema.defaultValue(column)).toBe("attached");
    expect(z.schema.defaultValue(column.min(1).describe("d"))).toBe("attached");
    expect(z.schema.defaultValue(column.optional())).toBe("attached");
    // zod's own method is still there, and its value wins.
    expect(z.schema.defaultValue(column.default("later"))).toBe("later");
  });

  it("does not read zod's own .default method as a default value", ({
    expect,
  }) => {
    // A schema shared between a settings atom, which chains `.default()`, and
    // an entity column, which does not. Calling the method leaves it behind
    // as an own property on the ORIGINAL schema (quest #Q341).
    const grain = z.enum(["day", "week", "month"]);
    void grain.default("month");

    expect(z.schema.defaultValue(grain)).toBe(undefined);
  });
});
