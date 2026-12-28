import { Alepha, z } from "alepha";
import { AlephaLogger } from "alepha/logger";
import { describe, it } from "vitest";

import { FormModel } from "../services/FormModel.ts";

/**
 * `FormModel.addCheck`: what a widget refuses beside the schema (#Q6461).
 */
describe("FormModel.addCheck", () => {
  const schema = z.object({
    code: z.text({ minLength: 2 }),
    note: z.text().optional(),
    contact: z.object({ phone: z.text().optional() }).optional(),
    rows: z.array(z.object({ code: z.text() })).optional(),
  });

  const create = async (
    options: {
      initialValues?: Record<string, unknown>;
      validate?: "submit" | "blur" | "change";
    } = {},
  ) => {
    const alepha = Alepha.create().with(AlephaLogger);
    await alepha.start();
    const submitted: unknown[] = [];
    const form = alepha.inject(FormModel, {
      lifetime: "transient",
      args: [
        "f",
        {
          schema,
          ...options,
          handler: (values: unknown) => {
            submitted.push(values);
          },
        },
      ],
    }) as FormModel<typeof schema>;
    return { form, submitted };
  };

  const upper = (value: unknown) =>
    String(value) === String(value).toUpperCase() ? undefined : "Capitals only";

  it("blocks the submit with an error on its field", async ({ expect }) => {
    const { form, submitted } = await create();
    form.addCheck("/code", upper);

    form.input.code.set("abc");
    await form.submit();
    expect(submitted).toEqual([]);
    expect(form.errors).toEqual({ "/code": "Capitals only" });

    // Refused once: the error leaves as soon as it is fixed.
    form.input.code.set("ABC");
    expect(form.errors).toEqual({});
    await form.submit();
    expect(submitted).toEqual([{ code: "ABC" }]);
  });

  it("speaks beside the schema's issues, and instead of them on its field", async ({
    expect,
  }) => {
    const { form } = await create();
    form.addCheck("/code", upper);
    form.addCheck("/note", upper);
    form.input.code.set("a");
    form.input.note.set("b");
    await form.submit();
    expect(form.errors).toEqual({
      "/code": "Capitals only",
      "/note": "Capitals only",
    });
  });

  it("leaves an empty field to the schema", async ({ expect }) => {
    const { form } = await create();
    form.addCheck("/code", () => "never");
    await form.submit();
    expect(form.errors).toEqual({ "/code": FormModel.REQUIRED_MESSAGE });
  });

  it("skips a value nobody changed since it was loaded", async ({ expect }) => {
    const { form, submitted } = await create({
      initialValues: { code: "old" },
    });
    form.addCheck("/code", upper);
    form.input.note.set("hello");
    await form.submit();
    expect(submitted).toEqual([{ code: "old", note: "hello" }]);

    form.input.code.set("older");
    await form.submit();
    expect(submitted).toHaveLength(1);
  });

  it("follows `validate` on blur", async ({ expect }) => {
    const { form } = await create({ validate: "blur" });
    form.addCheck("/code", upper);
    form.input.code.set("abc");
    expect(form.errors).toEqual({});
    form.blur("/code");
    expect(form.errors).toEqual({ "/code": "Capitals only" });
  });

  it("reaches a nested field and an array's row", async ({ expect }) => {
    const { form } = await create();
    form.addCheck("/contact/phone", upper);
    form.addCheck("/rows/0/code", upper);
    form.input.code.set("ABC");
    form.input.contact.set({ phone: "x" });
    form.input.rows.set([{ code: "y" }]);
    await form.submit();
    expect(form.errors).toEqual({
      "/contact/phone": "Capitals only",
      "/rows/0/code": "Capitals only",
    });
  });

  it("stops once removed, and removes only itself", async ({ expect }) => {
    const { form, submitted } = await create();
    const remove = form.addCheck("/code", () => "first");
    form.addCheck("/code", upper);
    remove();
    form.input.code.set("abc");
    await form.submit();
    expect(form.errors).toEqual({ "/code": "Capitals only" });
    expect(submitted).toEqual([]);
  });
});
