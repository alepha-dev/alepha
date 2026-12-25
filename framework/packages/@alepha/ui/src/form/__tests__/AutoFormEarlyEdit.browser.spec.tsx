import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { Alepha, z } from "alepha";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext } from "alepha/react";
import { type FormModel, useForm } from "alepha/react/form";
import { AlephaReactI18n } from "alepha/react/i18n";
import { type ReactNode, useLayoutEffect, useState } from "react";
import { beforeAll, describe, expect, it } from "vitest";

import { AutoForm, type AutoFormProps } from "../AutoForm.tsx";
import { Control } from "../Control.tsx";
import { useFormChanges } from "../useFormChanges.ts";

/**
 * What listens to a form hears an edit made once the form is on screen and
 * before its passive effects ran (#Q6350), and an `autoSave` form that opens
 * saves nothing by itself.
 */
describe("AutoForm, an edit made at once", () => {
  beforeAll(() => {
    globalThis.ResizeObserver ??= class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  });

  const schema = z.object({
    kind: z.enum(["a", "b"]).optional(),
    on: z.boolean().optional(),
    size: z.integer().optional(),
    due: z.date().optional(),
    note: z
      .text()
      .meta({
        $control: ({ form }: { form: FormModel<any> }) =>
          form.currentValues.kind === "b" ? { label: "Note for b" } : false,
      })
      .optional(),
    people: z.array(z.object({ name: z.text(), adult: z.boolean() })),
  });

  const opened = {
    kind: "a" as const,
    on: true,
    size: 3,
    due: "2026-01-02",
    people: [{ name: "Ada", adult: true }],
  };

  let submits: Array<Record<string, any>> = [];
  let model: FormModel<any>;
  let rerender = (_: Record<string, any>) => {};

  const Probe = (props: Partial<AutoFormProps<any>>) => {
    const [initialValues, setInitialValues] =
      useState<Record<string, any>>(opened);
    rerender = setInitialValues;
    const form = useForm({
      schema,
      initialValues,
      handler: (values) => {
        submits.push(values);
      },
    });
    model = form;
    return (
      <AutoForm
        form={form}
        fields={{ kind: { select: true }, on: { switch: true } }}
        {...props}
      />
    );
  };

  /**
   * Fields drawn without an `AutoForm`, whose own render on an edit would
   * refresh them.
   */
  const Loose = () => {
    const form = useForm({ schema, initialValues: opened, handler: () => {} });
    model = form;
    return (
      <>
        <Changes form={form} />
        <Control input={form.input.note} />
      </>
    );
  };

  const Changes = (props: { form: FormModel<any> }) => (
    <span data-testid="changes">{useFormChanges(props.form, true)}</span>
  );

  /**
   * Edits in a layout effect of the form's parent: after everything the form
   * does in its own commit, and before any passive effect.
   */
  const EditAtOnce = (props: { edit: () => void; children: ReactNode }) => {
    useLayoutEffect(() => {
      props.edit();
    }, []);
    return props.children;
  };

  const mount = async (ui: ReactNode) => {
    submits = [];
    const alepha = Alepha.create().with(AlephaLogger).with(AlephaReactI18n);
    await alepha.start();
    return render(
      <AlephaContext.Provider value={alepha}>{ui}</AlephaContext.Provider>,
    );
  };

  /**
   * Longer than the 10 ms the forms here wait before they save.
   */
  const settle = () =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
    });

  it("auto-saves it", async () => {
    await mount(
      <EditAtOnce edit={() => model.input.kind.set("b")}>
        <Probe autoSave={{ delay: 10 }} />
      </EditAtOnce>,
    );
    await waitFor(() => expect(submits).toHaveLength(1));
    expect(submits[0].kind).toBe("b");
  });

  it("saves nothing when the form opens, nor when its values arrive later", async () => {
    await mount(<Probe autoSave={{ delay: 10 }} />);
    await settle();
    expect(submits).toEqual([]);

    await act(async () =>
      rerender({ ...opened, people: [{ name: "Grace", adult: false }] }),
    );
    await settle();
    expect(model.currentValues.people[0].name).toBe("Grace");
    expect(submits).toEqual([]);
  });

  it("still saves an edit when the parent renders again before the delay", async () => {
    const ui = await mount(<Probe autoSave={{ delay: 30 }} />);
    fireEvent.click(ui.getAllByRole("switch")[0]);
    // `fields` is a new object on each of the parent's renders.
    await act(async () => rerender({ ...opened }));
    await waitFor(() => expect(submits).toHaveLength(1));
  });

  it("counts it, and refreshes what the other fields say", async () => {
    const ui = await mount(
      <EditAtOnce edit={() => model.input.kind.set("b")}>
        <Loose />
      </EditAtOnce>,
    );
    expect(ui.getByTestId("changes").textContent).toBe("1");
    expect(ui.queryByText("Note for b")).not.toBeNull();
  });

  it("shows a list written from outside", async () => {
    const ui = await mount(
      <EditAtOnce
        edit={() =>
          model.input.people.set([
            { name: "Grace", adult: true },
            { name: "Edsger", adult: true },
          ])
        }
      >
        <Probe />
      </EditAtOnce>,
    );
    expect(ui.queryByDisplayValue("Ada")).toBeNull();
    expect(ui.queryByDisplayValue("Grace")).not.toBeNull();
    expect(ui.queryByDisplayValue("Edsger")).not.toBeNull();
  });
});
