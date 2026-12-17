import { fireEvent, render, waitFor } from "@testing-library/react";
import { Alepha, z } from "alepha";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext } from "alepha/react";
import { useForm } from "alepha/react/form";
import { AlephaReactI18n } from "alepha/react/i18n";
import { setupJsdomMocks } from "alepha/testing/react";
import type { ReactNode } from "react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { Control } from "../Control.tsx";
import { ControlDate } from "../ControlDate.tsx";

/**
 * A time-only `ControlDate` hides the browser's native picker clock indicator
 * and wraps its single leading `<Clock>` icon in a button that focuses the
 * input and opens the native picker via `showPicker()` (#Q5438).
 */
describe("ControlDate (time input)", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha | undefined;

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (ui: ReactNode) => {
    alepha = Alepha.create().with(AlephaLogger).with(AlephaReactI18n);
    await alepha.start();
    return render(
      <AlephaContext.Provider value={alepha}>{ui}</AlephaContext.Provider>,
    );
  };

  it("hides the native picker indicator and wraps a single clock icon in a non-tabbable button", async () => {
    const Probe = () => {
      const form = useForm({
        schema: z.object({
          alarm: z.string().meta({ format: "time", title: "Alarm" }).optional(),
        }),
        handler: () => {},
      });
      return (
        <Control
          input={form.input.alarm}
          inputProps={{ className: "custom-width px-2" }}
        />
      );
    };

    const { container } = await mount(<Probe />);

    const input = container.querySelector(
      'input[type="time"]',
    ) as HTMLInputElement;
    expect(input).not.toBeNull();
    expect(input.className).toContain("ps-9");
    expect(input.className).toContain(
      "[&::-webkit-calendar-picker-indicator]:hidden",
    );
    expect(input.className).toContain("custom-width");

    const buttons = container.querySelectorAll("button");
    expect(buttons).toHaveLength(1);
    const clockButton = buttons[0];
    expect(clockButton.type).toBe("button");
    expect(clockButton.tabIndex).toBe(-1);
    expect(clockButton.getAttribute("aria-hidden")).toBe("true");
    expect(clockButton.disabled).toBe(false);
    expect(clockButton.querySelectorAll("svg")).toHaveLength(1);
    expect(container.querySelectorAll("svg")).toHaveLength(1);
  });

  it("focuses the input and calls showPicker() when the clock button is clicked", async () => {
    const Probe = () => {
      const form = useForm({
        schema: z.object({
          alarm: z.string().meta({ format: "time", title: "Alarm" }).optional(),
        }),
        handler: () => {},
      });
      return <ControlDate input={form.input.alarm} />;
    };

    const { container } = await mount(<Probe />);

    const input = container.querySelector(
      'input[type="time"]',
    ) as HTMLInputElement;
    const clockButton = container.querySelector("button") as HTMLButtonElement;

    let showPickerCalls = 0;
    input.showPicker = () => {
      showPickerCalls += 1;
    };

    fireEvent.click(clockButton);

    expect(document.activeElement).toBe(input);
    expect(showPickerCalls).toBe(1);
  });

  it("keeps the input focused when showPicker() throws", async () => {
    const Probe = () => {
      const form = useForm({
        schema: z.object({ alarm: z.string().optional() }),
        handler: () => {},
      });
      return <ControlDate input={form.input.alarm} time />;
    };

    const { container } = await mount(<Probe />);

    const input = container.querySelector(
      'input[type="time"]',
    ) as HTMLInputElement;
    const clockButton = container.querySelector("button") as HTMLButtonElement;

    input.showPicker = () => {
      throw new DOMException("Not allowed", "NotAllowedError");
    };

    expect(() => fireEvent.click(clockButton)).not.toThrow();
    expect(document.activeElement).toBe(input);
  });

  it("lets clicking and typing in the input work without triggering showPicker()", async () => {
    let written: unknown;

    const Probe = () => {
      const form = useForm({
        schema: z.object({
          alarm: z.string().meta({ format: "time", title: "Alarm" }).optional(),
        }),
        handler: () => {},
        onChange: (_key, value) => {
          written = value;
        },
      });
      return <ControlDate input={form.input.alarm} />;
    };

    const { container } = await mount(<Probe />);

    const input = container.querySelector(
      'input[type="time"]',
    ) as HTMLInputElement;

    let showPickerCalls = 0;
    input.showPicker = () => {
      showPickerCalls += 1;
    };

    fireEvent.click(input);
    input.focus();
    fireEvent.change(input, { target: { value: "08:30" } });

    await waitFor(() => expect(written).toBe("08:30"));
    expect(document.activeElement).toBe(input);
    expect(showPickerCalls).toBe(0);
  });

  it("disables the clock button when the field is disabled", async () => {
    const Probe = () => {
      const form = useForm({
        schema: z.object({
          alarm: z.string().meta({ format: "time", title: "Alarm" }).optional(),
        }),
        handler: () => {},
      });
      return <ControlDate input={form.input.alarm} disabled />;
    };

    const { container } = await mount(<Probe />);

    const input = container.querySelector(
      'input[type="time"]',
    ) as HTMLInputElement;
    const clockButton = container.querySelector("button") as HTMLButtonElement;

    let showPickerCalls = 0;
    input.showPicker = () => {
      showPickerCalls += 1;
    };

    expect(input.disabled).toBe(true);
    expect(clockButton.disabled).toBe(true);

    fireEvent.click(clockButton);
    expect(showPickerCalls).toBe(0);
  });
});
