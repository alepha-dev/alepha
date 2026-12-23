import { jsonSchemaToZod, type ZObject, z } from "alepha";
import { describe, expect, it } from "vitest";

import { autoGroupSchema } from "../autoFormGroups.ts";

/**
 * Twenty plain fields of a realm all sat under "General" (#Q6242).
 */
describe("autoGroupSchema", () => {
  const schema = z.object({
    name: z.string(),
    captcha: z.boolean().meta({ $control: { group: "Sign-in" } }),
    open: z.boolean().meta({ $control: { group: "Registration" } }),
    policy: z.object({ min: z.integer() }),
    methods: z
      .array(z.string())
      .meta({ $control: { group: "Sign-in" } })
      .default([]),
    limits: z
      .object({ perIp: z.integer() })
      .meta({ $control: { group: "Registration" } }),
  });

  it("puts a field in the group it names, in the order they are first named", () => {
    expect(autoGroupSchema(schema, {})).toEqual([
      { title: "General", icon: "cog", fields: ["name"] },
      { title: "Sign-in", fields: ["captcha", "methods"] },
      { title: "Registration", fields: ["open", "limits"] },
      { fields: ["policy"] },
    ]);
  });

  it("groups the same from the JSON schema an admin form receives", () => {
    const json = jsonSchemaToZod(z.toJSONSchema(schema)) as ZObject;
    expect(autoGroupSchema(json, {})).toEqual(autoGroupSchema(schema, {}));
  });

  it("translates a title under the form's prefix", () => {
    const french: Record<string, string> = {
      "parameters.realm.group.sign-in": "Connexion",
    };
    const groups = autoGroupSchema(schema, {
      i18nPrefix: "parameters.realm",
      tr: (key, options) => french[key] ?? options?.default ?? key,
    });
    expect(groups.map((it) => it.title)).toEqual([
      "General",
      "Connexion",
      "Registration",
      undefined,
    ]);
  });

  it("leaves a schema that names no group as it was", () => {
    const plain = z.object({
      name: z.string(),
      policy: z.object({ min: z.integer() }),
      rows: z.array(z.object({ id: z.string() })),
      tags: z.array(z.string()),
    });
    expect(autoGroupSchema(plain, {})).toEqual([
      { title: "General", icon: "cog", fields: ["name", "tags"] },
      { fields: ["policy"] },
      { fields: ["rows"] },
    ]);
  });
});
