import { render, screen } from "@testing-library/react";
import { Alepha, z } from "alepha";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext } from "alepha/react";
import { useForm } from "alepha/react/form";
import { AlephaReactI18n } from "alepha/react/i18n";
import { describe, expect, it } from "vitest";

import { Button } from "../../core/Button.tsx";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../core/Dialog.tsx";
import { ControlSelect } from "../ControlSelect.tsx";

const LONG =
  "The settings page draws the billing panel twice when the window is narrow and the sidebar is collapsed, then scrolls";

/**
 * A select whose value is longer than the dialog it sits in.
 *
 * The popup is a `grid`, and its one implicit column used to be `auto`: sized
 * to the min-content of its widest child. A long value in a select trigger
 * made that child wider than `max-w-*`, so the form grew past the popup, the
 * popup (`overflow-y-auto`, so `overflow-x` turns to `auto` too) scrolled
 * sideways, and the footer's buttons left the screen.
 *
 * ⚠️ jsdom does no layout, so this can only pin the classes. The measurement
 * that proves the behaviour was taken in a real browser, on a 2494x1412
 * viewport with a `sm:max-w-lg` dialog: without `grid-cols-1` the popup was
 * `clientWidth 512` / `scrollWidth 820`, its right edge at 1503 and `Run` at
 * 1795, out of reach. With it the popup is 512/512, `Run` ends at 1487, the
 * value ends in an ellipsis (420px shown of 722px) and the chevron keeps its
 * 16px, where a flex row had squeezed it to 6px. At 390px wide, 358/358.
 */
describe("ControlSelect with a long label inside a Dialog", () => {
  const Probe = () => {
    const form = useForm({
      schema: z.object({ feedback: z.text().optional() }),
      handler: () => {},
      initialValues: { feedback: "p21" },
    });
    return (
      <Dialog open>
        <DialogContent className="sm:max-w-lg" data-testid="dialog">
          <DialogHeader>
            <DialogTitle>Run work on feedback</DialogTitle>
            <DialogDescription>Pick the feedback to work on.</DialogDescription>
          </DialogHeader>
          <form {...form.props}>
            <ControlSelect
              input={form.input.feedback}
              label="Feedback"
              items={[{ value: "p21", label: LONG }]}
            />
          </form>
          <DialogFooter>
            <Button>Run</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  };

  const mount = async () => {
    const alepha = Alepha.create().with(AlephaLogger).with(AlephaReactI18n);
    await alepha.start();
    render(
      <AlephaContext.Provider value={alepha}>
        <Probe />
      </AlephaContext.Provider>,
    );
    return await screen.findByTestId("dialog");
  };

  it("sizes its one column to the popup, so a child can shrink below its content", async () => {
    const dialog = await mount();

    // `grid-cols-1` is `repeat(1, minmax(0, 1fr))`: the column's minimum is
    // 0, not the widest child's min-content.
    expect(dialog.className).toMatch(/(^|\s)grid(\s|$)/);
    expect(dialog.className).toMatch(/(^|\s)grid-cols-1(\s|$)/);
    // The caller's width cap still wins over the default.
    expect(dialog.className).toContain("sm:max-w-lg");
    expect(dialog.className).not.toContain("sm:max-w-sm");
  });

  it("truncates the value on the trigger and keeps the chevron at full size", async () => {
    const dialog = await mount();

    const value = await screen.findByText(LONG);
    expect(value.className).toMatch(/(^|\s)truncate(\s|$)/);
    // Every ancestor between the value and the popup can shrink, or the
    // ellipsis never shows.
    const row = value.closest("[data-slot=trigger-label]");
    expect(row?.className).toContain("min-w-0");

    const chevron = dialog.querySelector(".lucide-chevron-down");
    expect(chevron?.getAttribute("class")).toContain("shrink-0");
  });
});
