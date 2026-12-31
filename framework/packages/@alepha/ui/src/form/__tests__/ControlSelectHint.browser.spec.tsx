import { fireEvent, render, screen } from "@testing-library/react";
import { Alepha, z } from "alepha";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext } from "alepha/react";
import { useForm } from "alepha/react/form";
import { AlephaReactI18n } from "alepha/react/i18n";
import { describe, expect, it } from "vitest";

import { Control } from "../Control.tsx";

/**
 * An option's `hint` is a short fact drawn at the right of its row in the
 * list, as "2 of 3 free" beside a machine: muted, cut short when long, and
 * whole on hover. The closed trigger shows the label only.
 */
describe("ControlSelect - an option's hint", () => {
  const items = [
    { value: "a", label: "build-1", hint: "2 of 3 free" },
    { value: "b", label: "build-2" },
  ];

  const Probe = () => {
    const form = useForm({
      schema: z.object({ machine: z.text().optional() }),
      initialValues: { machine: "a" },
      handler: () => {},
    });
    return <Control input={form.input.machine} label="Machine" items={items} />;
  };

  it("draws the hint beside its option in the list, with its whole text on hover, and not on the trigger", async () => {
    const alepha = Alepha.create().with(AlephaLogger).with(AlephaReactI18n);
    await alepha.start();
    const ui = render(
      <AlephaContext.Provider value={alepha}>
        <Probe />
      </AlephaContext.Provider>,
    );
    const trigger = ui.getByRole("combobox");
    expect(trigger.textContent).toContain("build-1");
    expect(trigger.textContent).not.toContain("2 of 3 free");

    fireEvent.click(trigger);
    const first = await screen.findByRole("option", { name: /build-1/ });
    const hint = screen.getByTitle("2 of 3 free");
    expect(first.contains(hint)).toBe(true);
    expect(hint.textContent).toBe("2 of 3 free");
    expect(
      screen.getByRole("option", { name: /build-2/ }).querySelector("[title]"),
    ).toBeNull();
  });
});
