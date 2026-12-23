import { jsonSchemaToZod, type ZObject, z } from "alepha";
import { describe, expect, it } from "vitest";

import { parameterFields } from "../parameterFields.ts";

describe("parameterFields", () => {
  const schema = z.object({
    on: z.boolean(),
    seeded: z.boolean().default(false),
    maybe: z.boolean().optional(),
    mode: z.enum(["none", "optional", "required"]),
    maybeMode: z.enum(["a", "b"]).optional(),
    region: z.enum(["one", "two", "three", "four", "five"]),
    methods: z.array(z.enum(["code", "link"])),
    tags: z.array(z.string()),
    nested: z.object({ on: z.boolean(), name: z.string() }),
  });
  const expected = {
    on: { switch: true },
    seeded: { switch: true },
    mode: { segmented: true },
    methods: { chips: true },
    nested: { objectProps: { controlProps: { on: { switch: true } } } },
  };

  it("shows the choices that fit, where the field cannot be empty", () => {
    expect(parameterFields(schema)).toEqual(expected);
  });

  it("reads the same from the schema the API sends", () => {
    const sent = jsonSchemaToZod(z.toJSONSchema(schema)) as ZObject;

    expect(parameterFields(sent)).toEqual(expected);
  });
});
