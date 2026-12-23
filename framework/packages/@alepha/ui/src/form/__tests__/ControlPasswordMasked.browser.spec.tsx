import { fireEvent, render, waitFor } from "@testing-library/react";
import { Alepha, z } from "alepha";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext } from "alepha/react";
import { type FormModel, useForm } from "alepha/react/form";
import { AlephaReactI18n } from "alepha/react/i18n";
import { describe, it } from "vitest";

import { Control } from "../Control.tsx";

const schema = z.object({ secret: z.string().max(65_536) });

const MASK = "[-webkit-text-security:disc]";

/**
 * A `password` control hides its value whatever its schema's length limit,
 * which on any other text field draws a textarea (#Q6204).
 */
describe("Control password masking", () => {
  const setup = async (area: boolean) => {
    const alepha = Alepha.create().with(AlephaLogger).with(AlephaReactI18n);
    await alepha.start();
    let model: FormModel<typeof schema> | undefined;
    const Probe = () => {
      const form = useForm({ id: "s", schema, handler: () => {} });
      model = form;
      return (
        <form {...form.props}>
          <Control
            input={form.input.secret}
            label="Secret"
            password
            area={area}
            placeholder="Paste it"
          />
        </form>
      );
    };
    const ui = render(
      <AlephaContext.Provider value={alepha}>
        <Probe />
      </AlephaContext.Provider>,
    );
    const field = ui.getByPlaceholderText("Paste it");
    return { alepha, ui, field, form: () => model! };
  };

  it("is a masked input, even with a large limit", async ({ expect }) => {
    const { alepha, field } = await setup(false);
    expect(field.tagName).toBe("INPUT");
    expect(field.getAttribute("type")).toBe("password");
    await alepha.stop();
  });

  it("with `text`, stays a single line above the textarea limit", async ({
    expect,
  }) => {
    const alepha = Alepha.create().with(AlephaLogger).with(AlephaReactI18n);
    await alepha.start();
    const Probe = () => {
      const form = useForm({ id: "t", schema, handler: () => {} });
      return (
        <form {...form.props}>
          <Control input={form.input.secret} label="Line" text />
          <Control input={form.input.secret} label="Lines" />
        </form>
      );
    };
    const ui = render(
      <AlephaContext.Provider value={alepha}>
        <Probe />
      </AlephaContext.Provider>,
    );
    const tags = ui.getAllByRole("textbox").map((it) => it.tagName);
    expect(tags).toEqual(["INPUT", "TEXTAREA"]);
    await alepha.stop();
  });

  it("with `area`, masks a textarea and keeps the line breaks", async ({
    expect,
  }) => {
    const { alepha, ui, field, form } = await setup(true);
    expect(field.tagName).toBe("TEXTAREA");
    expect(field.className).toContain(MASK);
    expect(field.getAttribute("spellcheck")).toBe("false");

    const key = "-----BEGIN KEY-----\nabc\n-----END KEY-----";
    fireEvent.change(field, { target: { value: key } });
    await waitFor(() => expect(form().currentValues.secret).toBe(key));

    fireEvent.click(ui.getByRole("button", { name: "Show password" }));
    expect(field.className).not.toContain(MASK);
    fireEvent.click(ui.getByRole("button", { name: "Hide password" }));
    expect(field.className).toContain(MASK);
    await alepha.stop();
  });
});
