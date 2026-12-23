import { render, screen } from "@testing-library/react";
import { Alepha, z } from "alepha";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext } from "alepha/react";
import { useForm } from "alepha/react/form";
import { AlephaReactI18n } from "alepha/react/i18n";
import { describe, expect, it } from "vitest";

import { AutoForm, type AutoFormProps } from "../AutoForm.tsx";
import { Control } from "../Control.tsx";
import { widthFor } from "../grid.tsx";

/**
 * A generated form drew the glyph of its type in every field, and a box in a
 * box around every nested object (#Q6244).
 */
describe("AutoForm, the stacked look", () => {
  const schema = z.object({
    name: z.string(),
    email: z.email(),
    count: z.integer(),
    open: z.boolean(),
    token: z.string().meta({ $control: { icon: "key" } }),
    port: z.integer().meta({ $control: { icon: "wrench" } }),
    wide: z.integer().meta({ $control: { width: 75 } }),
    billing: z.object({ address: z.object({ city: z.string() }) }),
  });

  const mount = async (
    props: Partial<AutoFormProps<any>> = {},
    byHand = false,
  ) => {
    const alepha = Alepha.create().with(AlephaLogger).with(AlephaReactI18n);
    await alepha.start();
    const Probe = () => {
      const form = useForm({ schema, handler: () => {} });
      return byHand ? (
        <Control input={form.input.name} />
      ) : (
        <AutoForm form={form} {...props} />
      );
    };
    return render(
      <AlephaContext.Provider value={alepha}>
        <Probe />
      </AlephaContext.Provider>,
    );
  };

  const iconBeside = (label: RegExp) =>
    screen.getByLabelText(label).parentElement?.querySelector("svg");

  it("draws no icon guessed from the type, and keeps a named one", async () => {
    await mount();

    for (const label of [/^Name/, /^Email/, /^Count/]) {
      expect(iconBeside(label), String(label)).toBeNull();
    }
    expect(iconBeside(/^Token/)?.getAttribute("class")).toContain("lucide-key");
    expect(iconBeside(/^Port/)?.getAttribute("class")).toContain(
      "lucide-wrench",
    );
  });

  it("leaves a Control placed by hand its icon", async () => {
    await mount({}, true);

    expect(iconBeside(/^Name/)).toBeTruthy();
  });

  it("draws one border level around a nested object", async () => {
    const { container, unmount } = await mount();
    // Alone on the page the outer object is boxed, the one in it is not.
    expect(container.querySelectorAll("fieldset.rounded-md")).toHaveLength(1);
    unmount();

    const card = await mount({ card: true });
    expect(card.container.querySelectorAll("fieldset.rounded-md")).toHaveLength(
      0,
    );
  });

  it("sizes a field by what it holds, unless it says otherwise", async () => {
    const of = (name: keyof typeof schema.shape) =>
      widthFor({ schema: schema.shape[name] } as never);

    expect(of("name")).toBe(50);
    expect(of("count")).toBe(33);
    expect(of("open")).toBe(33);
    expect(of("wide")).toBe(75);
    expect(of("billing")).toBe(100);
  });
});
