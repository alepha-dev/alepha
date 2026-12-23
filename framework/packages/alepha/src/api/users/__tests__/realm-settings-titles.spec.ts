import { jsonSchemaToZod, z } from "alepha";
import { describe, expect, it } from "vitest";

import { realmRuntimeSettingsSchema } from "../atoms/realmAuthSettingsAtom.ts";

/**
 * The realm's settings are edited in a form generated from this schema, as
 * the admin API sends it (#Q6246).
 */
describe("realmRuntimeSettingsSchema", () => {
  const leaves = (schema: unknown, prefix = ""): [string, unknown][] =>
    Object.entries(z.schema.shape(z.schema.unwrap(schema))).flatMap(
      ([name, field]) => {
        const path = `${prefix}${name}`;
        return z.schema.isObject(z.schema.unwrap(field))
          ? [[path, field] as [string, unknown], ...leaves(field, `${path}.`)]
          : [[path, field] as [string, unknown]];
      },
    );

  it("titles every setting, and keeps the description of each field", () => {
    const sent = jsonSchemaToZod(z.toJSONSchema(realmRuntimeSettingsSchema));
    const missing = leaves(sent).flatMap(([path, field]) => {
      const meta = z.schema.meta(field as never) as
        | { title?: string; description?: string }
        | undefined;
      const isObject = z.schema.isObject(z.schema.unwrap(field));
      return meta?.title && (isObject || meta.description) ? [] : [path];
    });

    expect(missing).toEqual([]);
  });
});
