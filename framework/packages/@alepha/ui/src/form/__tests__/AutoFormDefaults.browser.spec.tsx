import { act, fireEvent, render, screen } from "@testing-library/react";
import { Alepha, z } from "alepha";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext } from "alepha/react";
import { type FormModel, useForm } from "alepha/react/form";
import { AlephaReactI18n } from "alepha/react/i18n";
import { setupJsdomMocks } from "alepha/testing/react";
import { beforeAll, describe, expect, it } from "vitest";

import { AutoForm } from "../AutoForm.tsx";

/**
 * A settings form says which fields depart from what the code ships with, and
 * takes them back one at a time (#Q6245).
 */
describe("AutoForm, default values", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  const schema = z.object({
    size: z.integer().meta({ $control: { unit: "bytes" } }),
    open: z.boolean().meta({ $control: { switch: true } }),
    asked: z.boolean().optional(),
    plan: z.enum(["free", "pro_team"]).meta({ $control: { segmented: true } }),
    methods: z
      .array(z.enum(["code", "link"]))
      .meta({ $control: { chips: true } }),
    note: z.string().optional(),
    secret: z.string().meta({ $control: { password: true } }),
    limits: z.object({ max: z.integer() }),
    rows: z.array(z.object({ name: z.string() })),
  });
  const defaults = {
    size: 64 * 1024 * 1024,
    open: true,
    plan: "pro_team",
    methods: ["code", "link"],
    secret: "changeme",
    limits: { max: 5 },
    rows: [],
  };

  const mount = async (values: Record<string, unknown>) => {
    const alepha = Alepha.create().with(AlephaLogger).with(AlephaReactI18n);
    await alepha.start();
    let form!: FormModel<any>;
    const Probe = () => {
      form = useForm({
        schema,
        initialValues: values as never,
        handler: () => {},
      }) as FormModel<any>;
      return (
        <AutoForm
          form={form}
          layout="row"
          defaultValues={defaults}
          showChanges
          disabledIfPristine
          actions={[{ label: "Export", onClick: () => {} }]}
        />
      );
    };
    const view = render(
      <AlephaContext.Provider value={alepha}>
        <Probe />
      </AlephaContext.Provider>,
    );
    const marks = () =>
      [
        ...view.container.querySelectorAll(
          "[data-slot=form-field-default] > span:not([aria-hidden])",
        ),
      ].map((it) => it.textContent);
    return { form, marks };
  };

  it("marks nothing while every field holds its default", async () => {
    // Another order is the same choice, and an empty text is no text.
    const { marks } = await mount({
      ...defaults,
      methods: ["link", "code"],
      note: "",
    });

    expect(marks()).toEqual([]);
  });

  it("says each default in the words its field shows", async () => {
    const { marks } = await mount({
      size: 1024,
      open: false,
      asked: true,
      plan: "free",
      methods: ["code"],
      note: "hello",
      secret: "s3cret",
      limits: { max: 9 },
      rows: [{ name: "a" }],
    });

    expect(marks()).toEqual([
      "Default 64 MB",
      "Default On",
      "Not set by default",
      "Default Pro Team",
      "Default Code, Link",
      "Not set by default",
      "Not the default",
      "Default 5",
      "Not set by default",
    ]);
  });

  it("takes back one field, nested or not, and leaves the others", async () => {
    const { form, marks } = await mount({
      ...defaults,
      size: 1024,
      limits: { max: 9 },
      rows: [{ name: "a" }],
    });

    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Use default for Max" }),
      );
    });
    expect(form.currentValues.limits).toEqual({ max: 5 });
    expect(form.currentValues.size).toBe(1024);

    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Use default for Rows" }),
      );
    });
    expect(form.currentValues.rows).toEqual([]);
    expect(marks()).toEqual(["Default 64 MB"]);
  });

  it("counts the unsaved edits and discards them", async () => {
    const { form } = await mount({ ...defaults, limits: { max: 9 } });
    const save = () =>
      screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;
    expect(save().disabled).toBe(true);
    expect(screen.getByRole("button", { name: "Export" })).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole("switch"));
    });
    expect(screen.getByRole("status").textContent).toBe("1 unsaved change");
    expect(screen.queryByRole("button", { name: "Export" })).toBeNull();
    await act(async () => {
      form.input.limits.items.max.set(3);
    });
    expect(screen.getByRole("status").textContent).toBe("2 unsaved changes");
    expect(save().disabled).toBe(false);

    // Put back by hand, a field is no longer an edit.
    await act(async () => {
      fireEvent.click(screen.getByRole("switch"));
    });
    expect(screen.getByRole("status").textContent).toBe("1 unsaved change");

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    });
    expect(form.currentValues.limits).toEqual({ max: 9 });
    expect(screen.queryByRole("status")).toBeNull();
    expect(save().disabled).toBe(true);
  });

  it("toggles a chip, in the options' order", async () => {
    const { form } = await mount({ ...defaults, methods: ["link"] });
    const code = screen.getByRole("button", { name: "Code" });
    expect(code.getAttribute("aria-pressed")).toBe("false");

    await act(async () => {
      fireEvent.click(code);
    });

    expect(code.getAttribute("aria-pressed")).toBe("true");
    expect(form.currentValues.methods).toEqual(["code", "link"]);
  });
});
