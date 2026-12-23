import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Alepha, jsonSchemaToZod, z } from "alepha";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext } from "alepha/react";
import { type FormModel, useForm } from "alepha/react/form";
import { AlephaReactI18n } from "alepha/react/i18n";
import { describe, expect, it } from "vitest";

import { AutoForm } from "../AutoForm.tsx";

/**
 * A parameter stored in bytes was typed as `67108864` (#Q6241).
 */
describe("Control with a unit", () => {
  const MB = 1024 * 1024;
  const schema = z.object({
    size: z
      .integer()
      .min(1024)
      .max(64 * MB)
      .meta({ title: "Size", $control: { unit: "bytes" } })
      .optional(),
  });

  const mount = async (
    initial: { size?: number } = { size: 25 * MB },
    formSchema: any = schema,
  ) => {
    const alepha = Alepha.create().with(AlephaLogger).with(AlephaReactI18n);
    await alepha.start();
    const seen: { form?: FormModel<any>; submitted: unknown[] } = {
      submitted: [],
    };
    const Probe = () => {
      const form = useForm({
        schema: formSchema,
        initialValues: initial,
        handler: (values: unknown) => {
          seen.submitted.push(values);
        },
      });
      seen.form = form;
      return <AutoForm form={form} />;
    };
    render(
      <AlephaContext.Provider value={alepha}>
        <Probe />
      </AlephaContext.Provider>,
    );
    return seen;
  };

  const amount = () => screen.getByLabelText<HTMLInputElement>(/^Size\*?$/);
  const unit = () => screen.getByRole("combobox", { name: "Size, unit" });
  const pick = async (name: string) => {
    fireEvent.click(unit());
    fireEvent.click(await screen.findByRole("option", { name }));
  };

  it("shows the amount and the unit, and holds the stored number", async () => {
    const seen = await mount();

    expect(amount().value).toBe("25");
    expect(unit().textContent).toContain("MB");

    fireEvent.change(amount(), { target: { value: "32" } });
    expect(seen.form?.currentValues.size).toBe(32 * MB);
  });

  it("keeps the unit while typing, whatever the value divides into", async () => {
    const seen = await mount();

    fireEvent.change(amount(), { target: { value: "1.5" } });
    expect(amount().value).toBe("1.5");
    expect(unit().textContent).toContain("MB");
    expect(seen.form?.currentValues.size).toBe(1.5 * MB);
  });

  it("keeps the amount when the unit changes, and rewrites the value", async () => {
    const seen = await mount();

    await pick("KB");
    expect(amount().value).toBe("25");
    expect(seen.form?.currentValues.size).toBe(25 * 1024);
  });

  it("empties the field", async () => {
    const seen = await mount();

    fireEvent.change(amount(), { target: { value: "" } });
    expect(seen.form?.currentValues.size).toBeUndefined();
  });

  it("follows a value set from outside, in the unit that suits it", async () => {
    const seen = await mount();

    fireEvent.change(amount(), { target: { value: "32" } });
    act(() => {
      seen.form?.input.size.set(512 * 1024);
    });
    expect(amount().value).toBe("512");
    expect(unit().textContent).toContain("KB");
  });

  it("refuses a bound in the unit shown", async () => {
    const seen = await mount();

    fireEvent.change(amount(), { target: { value: "65" } });
    await act(async () => {
      await seen.form?.submit();
    });
    await waitFor(() => {
      expect(screen.getByText("At most 64 MB")).toBeTruthy();
    });
    expect(seen.submitted).toHaveLength(0);
  });

  it("survives the JSON schema trip of an admin form", async () => {
    await mount({ size: 25 * MB }, jsonSchemaToZod(z.toJSONSchema(schema)));

    expect(amount().value).toBe("25");
    expect(unit()).toBeTruthy();
  });
});
