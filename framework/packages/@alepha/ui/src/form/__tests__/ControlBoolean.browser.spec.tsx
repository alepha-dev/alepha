import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Alepha, z } from "alepha";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext } from "alepha/react";
import { type BaseInputField, useFieldValue, useForm } from "alepha/react/form";
import { AlephaReactI18n } from "alepha/react/i18n";
import { setupJsdomMocks } from "alepha/testing/react";
import type { ReactNode } from "react";
import { beforeAll, describe, expect, it } from "vitest";

import { Control } from "../Control.tsx";

/**
 * A boolean field is a Yes / No select by default (#Q4774), so an optional
 * one can be left, or put back, to `undefined`; a switch always holds a
 * value. `switch` keeps the toggle.
 */
describe("Control boolean", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  const mount = async (ui: ReactNode) => {
    const alepha = Alepha.create().with(AlephaLogger).with(AlephaReactI18n);
    await alepha.start();
    return render(
      <AlephaContext.Provider value={alepha}>{ui}</AlephaContext.Provider>,
    );
  };

  const Reporter = (props: { input: BaseInputField }) => {
    const [value] = useFieldValue(props.input);
    return (
      <span data-testid="value">
        {value === undefined ? "∅" : String(value)}
      </span>
    );
  };

  const openPopup = () => {
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "ArrowDown" });
  };

  const pick = async (name: "Yes" | "No") => {
    openPopup();
    fireEvent.click(await screen.findByRole("option", { name }));
  };

  const clearButton = () =>
    screen.queryByRole("button", { name: "Clear selection" });

  it("renders a select with Yes and No, not a switch", async () => {
    const Probe = () => {
      const form = useForm({
        schema: z.object({ on: z.boolean().optional() }),
        handler: () => {},
      });
      return (
        <>
          <Control input={form.input.on} label="On" />
          <Reporter input={form.input.on} />
        </>
      );
    };
    await mount(<Probe />);

    expect(screen.queryByRole("switch")).toBeNull();
    openPopup();
    const rows = await screen.findAllByRole("option");
    expect(rows.map((row) => row.textContent)).toEqual(["Yes", "No"]);
  });

  it("writes true and false, not the strings", async () => {
    let seen: unknown[] = [];
    const Probe = () => {
      const form = useForm({
        schema: z.object({ on: z.boolean().optional() }),
        handler: () => {},
        onChange: (_key, value) => {
          seen = [...seen, value];
        },
      });
      return <Control input={form.input.on} label="On" />;
    };
    await mount(<Probe />);

    await pick("Yes");
    await waitFor(() => expect(seen.at(-1)).toBe(true));
    await pick("No");
    await waitFor(() => expect(seen.at(-1)).toBe(false));
  });

  it("starts an optional boolean empty and puts it back to undefined", async () => {
    const Probe = () => {
      const form = useForm({
        schema: z.object({ on: z.boolean().optional() }),
        handler: () => {},
      });
      return (
        <>
          <Control input={form.input.on} label="On" />
          <Reporter input={form.input.on} />
        </>
      );
    };
    await mount(<Probe />);

    expect(screen.getByTestId("value").textContent).toBe("∅");
    expect(screen.getByRole("combobox").textContent).toContain("None");

    await pick("Yes");
    await waitFor(() =>
      expect(screen.getByTestId("value").textContent).toBe("true"),
    );

    // Optional means clearable by default: the clear button is there.
    await waitFor(() => expect(clearButton()).not.toBeNull());
    fireEvent.click(clearButton()!);
    await waitFor(() =>
      expect(screen.getByTestId("value").textContent).toBe("∅"),
    );
  });

  it("starts a .default() boolean on its default, with no marker and no clear button", async () => {
    const Probe = () => {
      const form = useForm({
        schema: z.object({ on: z.boolean().default(false) }),
        handler: () => {},
      });
      return (
        <>
          <Control input={form.input.on} label="On" />
          <Reporter input={form.input.on} />
        </>
      );
    };
    const ui = await mount(<Probe />);

    expect(ui.container.textContent).not.toContain("*");
    expect(screen.getByTestId("value").textContent).toBe("false");
    expect(screen.getByRole("combobox").textContent).toContain("No");
    await pick("Yes");
    await waitFor(() =>
      expect(screen.getByTestId("value").textContent).toBe("true"),
    );
    // Emptied, it would submit its default anyway: no clear button offers it.
    expect(clearButton()).toBeNull();
  });

  it("finds the default of a boolean nested in an object", async () => {
    const Probe = () => {
      const form = useForm({
        schema: z.object({
          prefs: z.object({
            on: z.boolean().default(true),
            maybe: z.boolean().optional(),
          }),
        }),
        handler: () => {},
      });
      return (
        <>
          <Control input={form.input.prefs.items.on} label="On" />
          <Control input={form.input.prefs.items.maybe} label="Maybe" />
        </>
      );
    };
    await mount(<Probe />);

    const [on, maybe] = screen.getAllByRole("combobox");
    expect(on.textContent).toContain("Yes");
    expect(maybe.textContent).toContain("None");
    expect(clearButton()).toBeNull();
    fireEvent.keyDown(maybe, { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: "No" }));
    await waitFor(() => expect(clearButton()).not.toBeNull());
  });

  it("shows the required marker on a required boolean and keeps its value", async () => {
    const Probe = () => {
      const form = useForm({
        schema: z.object({ on: z.boolean() }),
        handler: () => {},
      });
      return (
        <>
          <Control input={form.input.on} label="On" />
          <Reporter input={form.input.on} />
        </>
      );
    };
    const ui = await mount(<Probe />);

    expect(ui.container.textContent).toContain("*");
    await pick("No");
    await waitFor(() =>
      expect(screen.getByTestId("value").textContent).toBe("false"),
    );
    expect(clearButton()).toBeNull();
    // Re-pressing the chosen row does not empty a required field.
    await pick("No");
    await waitFor(() =>
      expect(screen.getByTestId("value").textContent).toBe("false"),
    );
  });

  it("keeps the toggle with `switch`", async () => {
    const Probe = () => {
      const form = useForm({
        schema: z.object({ on: z.boolean().optional() }),
        initialValues: { on: false },
        handler: () => {},
      });
      return (
        <>
          <Control input={form.input.on} label="On" switch />
          <Reporter input={form.input.on} />
        </>
      );
    };
    await mount(<Probe />);

    expect(screen.queryByRole("combobox")).toBeNull();
    fireEvent.click(screen.getByRole("switch"));
    await waitFor(() =>
      expect(screen.getByTestId("value").textContent).toBe("true"),
    );
  });

  it("keeps the toggle with `$control: { switch: true }` in the schema", async () => {
    const Probe = () => {
      const form = useForm({
        schema: z.object({
          on: z
            .boolean()
            .optional()
            .meta({ $control: { switch: true } }),
        }),
        handler: () => {},
      });
      return <Control input={form.input.on} label="On" />;
    };
    await mount(<Probe />);

    expect(screen.getByRole("switch")).toBeTruthy();
    expect(screen.queryByRole("combobox")).toBeNull();
  });
});
