import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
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
 * The calendar opens where the field is (#Q6464): on the month of the day it
 * holds, and on today's only while it is empty.
 */
describe("Control (date), the month the calendar opens on", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    globalThis.ResizeObserver ??= class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  });

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const Probe = (props: { day?: string; range?: string[] }) => {
    const form = useForm({
      schema: z.object({
        day: z.date().optional(),
        range: z.dateRange().optional(),
      }),
      initialValues: { day: props.day, range: props.range },
      handler: () => {},
    });
    return <Control input={props.range ? form.input.range : form.input.day} />;
  };

  /** The month the calendar shows, as its grid is named. */
  const openedOn = async (props: { day?: string; range?: string[] }) => {
    alepha = Alepha.create().with(AlephaLogger).with(AlephaReactI18n);
    await alepha.start();
    render(
      <AlephaContext.Provider value={alepha}>
        <Probe {...props} />
      </AlephaContext.Provider>,
    );
    fireEvent.click(
      document.querySelector('[data-slot="date-trigger"]') as HTMLElement,
    );
    return await waitFor(() => {
      const grid = document.querySelector('[role="grid"]');
      expect(grid).not.toBeNull();
      return grid?.getAttribute("aria-label");
    });
  };

  it("is the picked day's", async () => {
    expect(await openedOn({ day: "2019-03-14" })).toBe("March 2019");
  });

  it("is the first day's, for a range", async () => {
    expect(await openedOn({ range: ["2019-03-14", "2019-05-02"] })).toBe(
      "March 2019",
    );
  });

  it("is today's while the field is empty", async () => {
    const today = new Intl.DateTimeFormat("en-US", {
      month: "long",
      year: "numeric",
    }).format(new Date());
    expect(await openedOn({})).toBe(today);
  });
});
