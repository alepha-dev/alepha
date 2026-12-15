import { render } from "@testing-library/react";
import { Alepha, z } from "alepha";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext } from "alepha/react";
import { useForm } from "alepha/react/form";
import { AlephaReactI18n } from "alepha/react/i18n";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";

import { Control } from "../Control.tsx";

/**
 * A single select's closed trigger draws the picked option's `icon` before
 * its label, as the list draws it beside the option: a colour swatch says
 * which value is picked before the word does. A multi-select names several
 * values, so its trigger draws none.
 */
describe("ControlSelect - the picked option's icon on the trigger", () => {
  const mount = (alepha: Alepha, ui: ReactNode) =>
    render(
      <AlephaContext.Provider value={alepha}>{ui}</AlephaContext.Provider>,
    );

  const start = async () => {
    const alepha = Alepha.create().with(AlephaLogger).with(AlephaReactI18n);
    await alepha.start();
    return alepha;
  };

  const items = ["red", "blue"].map((colour) => ({
    value: colour,
    label: colour,
    icon: <span data-testid={`swatch-${colour}`} />,
  }));

  const Probe = (props: { multi?: boolean; value?: string }) => {
    const form = useForm({
      schema: z.object({
        colour: props.multi
          ? z.array(z.text()).optional()
          : z.text().optional(),
      }),
      initialValues: props.multi
        ? { colour: props.value ? [props.value] : [] }
        : { colour: props.value },
      handler: () => {},
    });
    return <Control input={form.input.colour} label="Colour" items={items} />;
  };

  it("draws the picked option's icon on a single select", async () => {
    const alepha = await start();
    const ui = mount(alepha, <Probe value="blue" />);

    const icon = ui.container.querySelector(
      '[data-slot="trigger-option-icon"]',
    );
    expect(icon?.querySelector('[data-testid="swatch-blue"]')).toBeTruthy();
    expect(ui.container.querySelector('[data-testid="swatch-red"]')).toBeNull();
  });

  it("draws none while nothing is picked, nor on a multi-select", async () => {
    const alepha = await start();
    const empty = mount(alepha, <Probe />);
    expect(
      empty.container.querySelector('[data-slot="trigger-option-icon"]'),
    ).toBeNull();
    empty.unmount();

    const multi = mount(alepha, <Probe multi value="blue" />);
    expect(
      multi.container.querySelector('[data-slot="trigger-option-icon"]'),
    ).toBeNull();
  });
});
