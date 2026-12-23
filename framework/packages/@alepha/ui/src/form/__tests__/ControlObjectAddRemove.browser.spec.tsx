import { fireEvent, render, waitFor } from "@testing-library/react";
import { Alepha, z } from "alepha";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext } from "alepha/react";
import { type BaseInputField, useFieldValue, useForm } from "alepha/react/form";
import { AlephaReactI18n } from "alepha/react/i18n";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";

import { ControlObject } from "../ControlObject.tsx";

/**
 * A nested group's own lifecycle (#Q6240). An optional group is added and
 * removed from the UI; the schema answers which one it is, and a caller opts
 * out of removing. A required one is always there: it used to wait behind the
 * same button, although the form could not be sent without it.
 */
describe("ControlObject add and remove", () => {
  const mount = (alepha: Alepha, ui: ReactNode) =>
    render(
      <AlephaContext.Provider value={alepha}>{ui}</AlephaContext.Provider>,
    );

  const start = async () => {
    const alepha = Alepha.create().with(AlephaLogger).with(AlephaReactI18n);
    await alepha.start();
    return alepha;
  };

  /**
   * Renders the bound value, so the assertions read form state rather than
   * whether some child input happens to be on screen.
   */
  const Reporter = (props: { input: BaseInputField }) => {
    const [value] = useFieldValue(props.input);
    return (
      <span data-testid="value">
        {value === undefined ? "∅" : JSON.stringify(value)}
      </span>
    );
  };

  const Probe = (props: { required?: boolean; clearable?: boolean }) => {
    const address = z.object({
      city: z.text().optional(),
      country: z.text().default("FR"),
    });
    const form = useForm({
      schema: z.object(
        props.required ? { address } : { address: address.optional() },
      ),
      handler: () => {},
    });
    return (
      <>
        <ControlObject
          input={form.input.address}
          label="Address"
          clearable={props.clearable}
        />
        <Reporter input={form.input.address} />
        <button type="button" onClick={() => form.reset()}>
          Reset form
        </button>
      </>
    );
  };

  const add = async (ui: ReturnType<typeof render>) => {
    fireEvent.click(await ui.findByRole("button", { name: "Add Address" }));
    await waitFor(() => {
      expect(ui.getByTestId("value").textContent).not.toBe("∅");
    });
  };

  const city = (ui: ReturnType<typeof render>) =>
    ui.getByLabelText("City") as HTMLInputElement;

  it("shows a required group's fields with nothing to press", async () => {
    const ui = mount(await start(), <Probe required />);

    expect(city(ui)).toBeTruthy();
    expect(ui.queryByRole("button", { name: /Add|Remove/ })).toBeNull();
  });

  it("removes an optional group", async () => {
    const ui = mount(await start(), <Probe />);
    await add(ui);

    fireEvent.click(ui.getByRole("button", { name: "Remove Address" }));

    await waitFor(() => {
      expect(ui.getByTestId("value").textContent).toBe("∅");
    });
    expect(ui.queryByLabelText("City")).toBeNull();
  });

  it("puts every value back on Undo", async () => {
    const ui = mount(await start(), <Probe />);
    await add(ui);
    fireEvent.change(city(ui), { target: { value: "Ghent" } });
    fireEvent.change(ui.getByLabelText("Country"), {
      target: { value: "BE" },
    });

    fireEvent.click(ui.getByRole("button", { name: "Remove Address" }));
    fireEvent.click(await ui.findByRole("button", { name: "Undo" }));

    await waitFor(() => expect(city(ui).value).toBe("Ghent"));
    expect((ui.getByLabelText("Country") as HTMLInputElement).value).toBe("BE");
  });

  it("moves focus to what replaced the pressed button", async () => {
    const ui = mount(await start(), <Probe />);
    await add(ui);

    // The group, not its first field: Enter held down on Add would submit
    // the form from there.
    expect(document.activeElement).toBe(
      ui.getByRole("group", { name: "Address" }),
    );

    fireEvent.click(ui.getByRole("button", { name: "Remove Address" }));
    await waitFor(() => {
      expect(document.activeElement).toBe(
        ui.getByRole("button", { name: "Undo" }),
      );
    });
  });

  it("offers Add again, not Undo, once the form was reset", async () => {
    const ui = mount(await start(), <Probe />);
    await add(ui);
    fireEvent.click(ui.getByRole("button", { name: "Remove Address" }));
    await ui.findByRole("button", { name: "Undo" });

    fireEvent.click(ui.getByRole("button", { name: "Reset form" }));

    await ui.findByRole("button", { name: "Add Address" });
  });

  it("lets a caller opt out with clearable={false}", async () => {
    const ui = mount(await start(), <Probe clearable={false} />);
    await add(ui);

    expect(ui.queryByRole("button", { name: "Remove Address" })).toBeNull();
  });
});
