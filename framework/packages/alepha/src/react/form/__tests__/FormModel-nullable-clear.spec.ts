import { Alepha, z } from "alepha";
import { AlephaLogger } from "alepha/logger";
import { describe, it } from "vitest";

import { FormModel } from "../services/FormModel.ts";

/**
 * Clearing a `.nullable()` field must store `null` rather than `undefined`,
 * so JSON PATCH submissions serialize `{ field: null }` instead of omitting
 * the key (#Q5516).
 */
describe("FormModel clearing nullable fields", () => {
  const create = async () => {
    const alepha = Alepha.create().with(AlephaLogger);
    await alepha.start();
    return alepha;
  };

  it("stores null when clearing nullable fields across every wrapper order", async ({
    expect,
  }) => {
    const schema = z
      .object({
        nullableOnly: z.text().nullable(),
        nullableOptional: z.text().nullable().optional(),
        optionalNullable: z.text().optional().nullable(),
        nullableDefault: z.text().nullable().default("claude"),
        nullableUnion: z.union([z.text(), z.null()]).optional(),
        optionalOnly: z.text().optional(),
        untouchedNullable: z.text().nullable().optional(),
      })
      .partial();

    const alepha = await create();
    let submitted: Record<string, any> | undefined;
    const form = alepha.inject(FormModel, {
      lifetime: "transient",
      args: [
        "f-clear",
        {
          id: "f-clear",
          schema,
          initialValues: {
            nullableOnly: "a",
            nullableOptional: "b",
            optionalNullable: "c",
            nullableDefault: "d",
            nullableUnion: "e",
            optionalOnly: "f",
          },
          handler: (values: Record<string, any>) => {
            submitted = values;
          },
        },
      ],
    }) as FormModel<typeof schema>;

    form.input.nullableOnly.set(undefined);
    form.input.nullableOptional.set(undefined);
    form.input.optionalNullable.set(null);
    form.input.nullableDefault.set(undefined);
    form.input.nullableUnion.set(undefined);
    form.input.optionalOnly.set(undefined);

    await form.submit();

    expect(submitted).toBeDefined();
    expect(submitted).toEqual({
      nullableOnly: null,
      nullableOptional: null,
      optionalNullable: null,
      nullableDefault: null,
      nullableUnion: null,
      optionalOnly: undefined,
    });
    expect(Object.hasOwn(submitted!, "untouchedNullable")).toBe(false);

    const wire = JSON.parse(JSON.stringify(submitted));
    expect(wire).toEqual({
      nullableOnly: null,
      nullableOptional: null,
      optionalNullable: null,
      nullableDefault: null,
      nullableUnion: null,
    });
  });

  it("clears nullable number, date, and boolean fields to null on empty input", async ({
    expect,
  }) => {
    const schema = z.object({
      count: z.integer().nullable().optional(),
      dueDate: z.date().nullable().optional(),
      active: z.boolean().nullable().optional(),
      optCount: z.integer().optional(),
    });

    const alepha = await create();
    let submitted: Record<string, any> | undefined;
    const form = alepha.inject(FormModel, {
      lifetime: "transient",
      args: [
        "f-scalars",
        {
          id: "f-scalars",
          schema,
          initialValues: {
            count: 5,
            dueDate: "2026-12-17",
            active: true,
            optCount: 3,
          },
          handler: (values: Record<string, any>) => {
            submitted = values;
          },
        },
      ],
    }) as FormModel<typeof schema>;

    form.input.count.set("");
    form.input.dueDate.set("");
    form.input.active.set("");
    form.input.optCount.set("");

    await form.submit();

    expect(submitted).toEqual({
      count: null,
      dueDate: null,
      active: null,
      optCount: undefined,
    });
  });

  it("clears flattened children when a nullable nested object is cleared to null", async ({
    expect,
  }) => {
    const schema = z.object({
      billing: z
        .object({
          currency: z.text().default("EUR"),
          vat: z.text().optional(),
        })
        .nullable()
        .optional(),
    });

    const alepha = await create();
    let submitted: Record<string, any> | undefined;
    const form = alepha.inject(FormModel, {
      lifetime: "transient",
      args: [
        "f-obj",
        {
          id: "f-obj",
          schema,
          initialValues: {
            billing: { currency: "USD", vat: "EU123" },
          },
          handler: (values: Record<string, any>) => {
            submitted = values;
          },
        },
      ],
    }) as FormModel<typeof schema>;

    form.input.billing.set(undefined);
    expect(form.currentValues).toEqual({ billing: null });

    await form.submit();
    expect(submitted).toEqual({ billing: null });

    // Re-initialising after clearing re-applies inner defaults cleanly.
    form.input.billing.set({});
    expect(form.currentValues).toEqual({ billing: { currency: "EUR" } });
  });

  it("tracks dirty state cleanly when clearing and restoring nullable fields", async ({
    expect,
  }) => {
    const schema = z.object({
      model: z.text().nullable().optional(),
    });

    const alepha = await create();
    const formFromSet = alepha.inject(FormModel, {
      lifetime: "transient",
      args: [
        "f-dirty-1",
        {
          id: "f-dirty-1",
          schema,
          initialValues: { model: "claude-sonnet" },
          handler: () => {},
        },
      ],
    }) as FormModel<typeof schema>;

    expect(formFromSet.hasUnsavedValues()).toBe(false);
    formFromSet.input.model.set(undefined);
    expect(formFromSet.hasUnsavedValues()).toBe(true);

    const formFromNull = alepha.inject(FormModel, {
      lifetime: "transient",
      args: [
        "f-dirty-2",
        {
          id: "f-dirty-2",
          schema,
          initialValues: { model: null },
          handler: () => {},
        },
      ],
    }) as FormModel<typeof schema>;

    formFromNull.input.model.set("claude-sonnet");
    expect(formFromNull.hasUnsavedValues()).toBe(true);
    formFromNull.input.model.set(undefined);
    expect(formFromNull.hasUnsavedValues()).toBe(false);
  });
});
