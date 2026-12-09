import { Alepha, jsonSchemaToZod, type ZObject, z } from "alepha";
import { AlephaLogger } from "alepha/logger";
import { describe, it } from "vitest";

import { FormModel } from "../services/FormModel.ts";
import { parseField } from "../services/parseField.ts";

/**
 * A string with a closed set of values renders as a select (#Q3425), whether
 * it is written as `z.enum` or as a union of string literals. The realm's
 * email and username requirements were literal unions and rendered as free
 * text boxes in Admin > Parameters, so any value could be typed.
 */
describe("parseField on a closed set of strings", () => {
  const schema = z.object({
    asEnum: z.enum(["none", "optional", "required"]),
    asLiterals: z.union([
      z.literal("none"),
      z.literal("optional"),
      z.literal("email"),
    ]),
    optionalLiterals: z.union([z.literal("a"), z.literal("b")]).optional(),
    mixed: z.union([z.literal("a"), z.string()]),
    numbers: z.union([z.literal(1), z.literal(2)]),
    free: z.string(),
    arrayOfEnum: z
      .array(z.enum(["code", "password", "passkey"]))
      .min(1)
      .default(["password"]),
    arrayOfLiterals: z.array(z.union([z.literal("x"), z.literal("y")])),
    arrayOfStrings: z.array(z.string()),
  });

  const fields = async () => {
    const alepha = Alepha.create().with(AlephaLogger);
    await alepha.start();
    const form = alepha.inject(FormModel, {
      lifetime: "transient",
      args: ["f1", { id: "f1", schema, handler: () => {} }],
    }) as FormModel<any>;
    return (name: string) => parseField(form.input[name]);
  };

  it("offers an enum's values", async ({ expect }) => {
    const field = await fields();
    expect(field("asEnum").isEnum).toBe(true);
    expect(field("asEnum").enum).toEqual(["none", "optional", "required"]);
  });

  it("offers a union of string literals the same way", async ({ expect }) => {
    const field = await fields();
    expect(field("asLiterals").isEnum).toBe(true);
    expect(field("asLiterals").type).toBe("string");
    expect(field("asLiterals").enum).toEqual(["none", "optional", "email"]);
    expect(field("optionalLiterals").enum).toEqual(["a", "b"]);
  });

  it("keeps a union that is not a closed set of strings a free field", async ({
    expect,
  }) => {
    const field = await fields();
    expect(field("mixed").isEnum).toBe(false);
    expect(field("numbers").isEnum).toBe(false);
    expect(field("free").isEnum).toBe(false);
  });

  it("offers every value of an array's closed set, not only the ones saved (#Q4826)", async ({
    expect,
  }) => {
    const field = await fields();
    expect(field("arrayOfEnum").isArray).toBe(true);
    expect(field("arrayOfEnum").isEnum).toBe(false);
    expect(field("arrayOfEnum").enum).toEqual(["code", "password", "passkey"]);
    expect(field("arrayOfLiterals").enum).toEqual(["x", "y"]);
    expect(field("arrayOfStrings").enum).toBeUndefined();
  });

  it("offers them through a schema rebuilt from JSON Schema, as Admin > Parameters does", async ({
    expect,
  }) => {
    const alepha = Alepha.create().with(AlephaLogger);
    await alepha.start();
    const rebuilt = jsonSchemaToZod({
      type: "object",
      properties: {
        signIn: {
          type: "array",
          minItems: 1,
          default: ["password"],
          items: { type: "string", enum: ["code", "password", "passkey"] },
        },
      },
      required: ["signIn"],
    }) as ZObject;
    const form = alepha.inject(FormModel, {
      lifetime: "transient",
      args: ["f2", { id: "f2", schema: rebuilt, handler: () => {} }],
    }) as FormModel<any>;
    expect(parseField(form.input.signIn).enum).toEqual([
      "code",
      "password",
      "passkey",
    ]);
  });
});
