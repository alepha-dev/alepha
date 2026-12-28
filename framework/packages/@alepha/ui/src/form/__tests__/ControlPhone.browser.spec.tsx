import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { Alepha, z, type ZObject } from "alepha";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext } from "alepha/react";
import { type FormModel, useForm } from "alepha/react/form";
import { AlephaReactI18n } from "alepha/react/i18n";
import { beforeEach, describe, it } from "vitest";

import { AutoForm } from "../AutoForm.tsx";
import { Control, type ControlProps } from "../Control.tsx";
// The numbering tables are a lazy chunk: imported with the file, so no test
// waits on a cold import of them.
import * as phoneNumbers from "../phoneNumbers.ts";

void phoneNumbers;

describe("Control on a phone number", () => {
  let submitted: unknown[] = [];
  let model: FormModel<any>;

  beforeEach(() => {
    submitted = [];
  });

  interface ProbeProps {
    schema: ZObject;
    initialValues?: Record<string, unknown>;
    control?: Partial<ControlProps>;
    auto?: boolean;
  }

  const Probe = (props: ProbeProps) => {
    const form = useForm({
      id: "p",
      schema: props.schema,
      initialValues: props.initialValues as never,
      handler: (values) => {
        submitted.push(values);
      },
    });
    model = form;
    if (props.auto) return <AutoForm form={form} />;
    return (
      <form {...form.props}>
        <Control
          input={(form.input as any).phone}
          country="FR"
          {...props.control}
        />
      </form>
    );
  };

  const mount = async (props: ProbeProps) => {
    const alepha = Alepha.create().with(AlephaLogger).with(AlephaReactI18n);
    await alepha.start();
    return render(
      <AlephaContext.Provider value={alepha}>
        <Probe {...props} />
      </AlephaContext.Provider>,
    );
  };

  const number = () => document.getElementById("p-phone") as HTMLInputElement;
  const country = () =>
    document.querySelector<HTMLButtonElement>(
      '[data-slot="control-phone-country"]',
    );
  const type = (value: string) =>
    fireEvent.change(number(), { target: { value } });
  const loaded = () => waitFor(() => country() ?? Promise.reject());
  const submit = () => act(() => model.submit());

  const e164 = z.object({ phone: z.e164() });

  it("reads a national number as E.164 and lays it out", async ({ expect }) => {
    await mount({ schema: e164 });
    await loaded();
    expect(number().type).toBe("tel");
    expect(number().autocomplete).toBe("tel");

    type("0612345678");
    expect(number().value).toBe("6 12 34 56 78");
    await submit();
    expect(submitted).toEqual([{ phone: "+33612345678" }]);
  });

  it("follows a calling code to its country", async ({ expect }) => {
    await mount({ schema: e164 });
    await loaded();
    type("+32470123456");
    expect(country()?.textContent).toContain("+32");
    expect(number().value).toBe("470 12 34 56");
  });

  it("blocks the submit of a number its country does not use", async ({
    expect,
  }) => {
    await mount({ schema: e164 });
    await loaded();
    // The pattern of `z.e164()` accepts it.
    type("12");
    await submit();
    expect(submitted).toEqual([]);
    expect(model.errors).toEqual({
      "/phone": "This phone number is not valid",
    });
    await waitFor(() =>
      expect(number().getAttribute("aria-invalid")).toBe("true"),
    );

    type("0612345678");
    await waitFor(() =>
      expect(number().hasAttribute("aria-invalid")).toBe(false),
    );
    await submit();
    expect(submitted).toEqual([{ phone: "+33612345678" }]);
  });

  it("leaves a stored value alone until it is edited", async ({ expect }) => {
    const schema = z.object({
      phone: z.text({ format: "tel" }).optional(),
      note: z.text().optional(),
    });
    await mount({ schema, initialValues: { phone: "06 12 34 56 78" } });
    await loaded();
    expect(number().value).toBe("6 12 34 56 78");
    expect(model.currentValues.phone).toBe("06 12 34 56 78");

    type("6 12 34 56 7");
    type("6 12 34 56 79");
    expect(model.currentValues.phone).toBe("+33612345679");
  });

  it("lets a record be saved with an old number nobody touched", async ({
    expect,
  }) => {
    const schema = z.object({
      phone: z.text({ format: "tel" }).optional(),
      note: z.text().optional(),
    });
    await mount({ schema, initialValues: { phone: "ask the desk" } });
    await loaded();
    act(() => {
      (model.input as any).note.set("hello");
    });
    await submit();
    expect(submitted).toEqual([{ phone: "ask the desk", note: "hello" }]);
  });

  it("picks a country from the list, and keeps it on an empty field", async ({
    expect,
  }) => {
    await mount({ schema: e164 });
    await loaded();
    fireEvent.click(country()!);
    const search = await waitFor(
      () =>
        document.querySelector<HTMLInputElement>(
          '[data-slot="combobox-content"] input',
        ) ?? Promise.reject(),
    );
    fireEvent.change(search, { target: { value: "belg" } });
    const option = await waitFor(() => {
      const options = [...document.querySelectorAll('[role="option"]')];
      expect(options).toHaveLength(1);
      return options[0]!;
    });
    fireEvent.click(option);
    await waitFor(() => expect(country()?.textContent).toContain("+32"));
    // Nothing was typed: the form is not dirty for a country alone.
    expect(model.currentValues.phone).toBeUndefined();

    type("470123456");
    expect(model.currentValues.phone).toBe("+32470123456");
  });

  it("shows what the form holds after a reset", async ({ expect }) => {
    await mount({ schema: e164, initialValues: { phone: "+33612345678" } });
    await loaded();
    type("+32470123456");
    act(() => model.reset());
    expect(number().value).toBe("6 12 34 56 78");
    expect(country()?.textContent).toContain("+33");
  });

  it("clears an optional number", async ({ expect }) => {
    await mount({
      schema: z.object({ phone: z.e164().optional() }),
      initialValues: { phone: "+33612345678" },
    });
    await loaded();
    fireEvent.click(document.querySelector('[data-slot="control-clear"]')!);
    expect(number().value).toBe("");
    await submit();
    expect(submitted).toEqual([{}]);
  });

  it("is drawn by AutoForm, from a format or from $control", async ({
    expect,
  }) => {
    await mount({
      auto: true,
      schema: z.object({
        phone: z.e164(),
        office: z.string().meta({ $control: { phone: true, country: "BE" } }),
      }),
    });
    await loaded();
    const dials = [
      ...document.querySelectorAll('[data-slot="control-phone-country"]'),
    ].map((element) => element.textContent);
    expect(dials).toHaveLength(2);
    expect(dials[1]).toContain("+32");
  });

  it("stays a plain phone input with phone={false}", async ({ expect }) => {
    await mount({ schema: e164, control: { phone: false } });
    await act(async () => {});
    expect(country()).toBeNull();
    expect(number().type).toBe("tel");
    type("0612345678");
    expect(number().value).toBe("0612345678");
  });
});
