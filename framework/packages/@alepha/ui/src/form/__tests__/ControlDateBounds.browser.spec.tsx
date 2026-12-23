import { fireEvent, render, waitFor } from "@testing-library/react";
import { Alepha, z } from "alepha";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext } from "alepha/react";
import { useForm } from "alepha/react/form";
import { AlephaReactI18n } from "alepha/react/i18n";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

// The calendar is a lazy chunk: imported with the file so the first popover
// does not wait on a cold import (see `ControlDateRange.browser.spec.tsx`).
import { Calendar } from "../../calendar/Calendar.tsx";
import { Control } from "../Control.tsx";

void Calendar;

/**
 * `min` and `max` bound the value itself, not only the months the calendar
 * opens on: the days outside them cannot be clicked, and a time outside
 * them on their own day is brought back to the bound.
 */
describe("Control (date-time with min and max)", () => {
  beforeAll(() => {
    globalThis.ResizeObserver ??= class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  });

  let written: unknown;
  let alepha: Alepha | undefined;

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  // Local times, in this month, so the calendar opens on them whatever the
  // runtime's time zone.
  const now = new Date();
  const at = (day: number, hours: number, minutes = 0) =>
    new Date(now.getFullYear(), now.getMonth(), day, hours, minutes);
  const min = at(10, 12);
  const max = at(20, 18);

  const Probe = (props: { initial: string }) => {
    const form = useForm({
      schema: z.object({ at: z.datetime().optional() }),
      initialValues: { at: props.initial },
      handler: () => {},
      onChange: (_key, value) => {
        written = value;
      },
    });
    return <Control input={form.input.at} min={min.toISOString()} max={max} />;
  };

  const open = async (initial: Date) => {
    written = undefined;
    alepha = Alepha.create().with(AlephaLogger).with(AlephaReactI18n);
    await alepha.start();
    render(
      <AlephaContext.Provider value={alepha}>
        <Probe initial={initial.toISOString()} />
      </AlephaContext.Provider>,
    );
    const trigger = await waitFor(() => {
      const found = document.querySelector('[data-slot="date-trigger"]');
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    fireEvent.click(trigger);
  };

  const day = (label: string) =>
    waitFor(() => {
      const found = [
        ...document.querySelectorAll('[role="gridcell"] button'),
      ].find((button) => button.textContent === label);
      expect(found).toBeDefined();
      return found as HTMLButtonElement;
    });

  it("disables the days outside the bounds and keeps the bounds' own days", async () => {
    await open(at(15, 14, 30));
    expect((await day("9")).disabled).toBe(true);
    expect((await day("10")).disabled).toBe(false);
    expect((await day("20")).disabled).toBe(false);
    expect((await day("21")).disabled).toBe(true);
  });

  it("lowers a picked day's time to max on max's day", async () => {
    await open(at(15, 20));
    fireEvent.click(await day("20"));
    await waitFor(() => expect(typeof written).toBe("string"));
    expect(new Date(written as string).getTime()).toBe(max.getTime());
  });

  it("raises a typed time to min on min's day", async () => {
    await open(at(10, 14));
    const time = document.querySelector(
      'input[type="time"]',
    ) as HTMLInputElement;
    expect(time.min).toBe("12:00");
    fireEvent.change(time, { target: { value: "09:00" } });
    await waitFor(() => expect(typeof written).toBe("string"));
    expect(new Date(written as string).getTime()).toBe(min.getTime());
  });

  it("draws the time box as the time field does, its clock opening the picker", async () => {
    await open(at(15, 14, 30));
    const time = document.querySelector(
      'input[type="time"]',
    ) as HTMLInputElement;
    expect(time.value).toBe("14:30");
    expect(time.className).toContain(
      "[&::-webkit-calendar-picker-indicator]:hidden",
    );

    let showPickerCalls = 0;
    time.showPicker = () => {
      showPickerCalls += 1;
    };
    const clocks = time.parentElement!.querySelectorAll("button");
    expect(clocks).toHaveLength(1);
    fireEvent.click(clocks[0]!);
    expect(document.activeElement).toBe(time);
    expect(showPickerCalls).toBe(1);
  });
});
