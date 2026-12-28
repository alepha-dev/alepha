import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { Alepha, z } from "alepha";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext } from "alepha/react";
import { type FormModel, useForm } from "alepha/react/form";
import { AlephaReactI18n } from "alepha/react/i18n";
import { renderToString } from "react-dom/server";
import { describe, it } from "vitest";

import { Control } from "../Control.tsx";

/**
 * A file of its own: the numbering tables are kept for the life of the
 * module, so only the first field of a file is ever seen without them.
 */
describe("a phone field before its numbering tables", () => {
  let model: FormModel<any>;

  const Probe = () => {
    const form = useForm({
      id: "p",
      schema: z.object({ phone: z.e164() }),
      handler: () => {},
    });
    model = form;
    return <Control input={form.input.phone} country="FR" />;
  };

  it("takes what is typed, keeps the input, and reads it once they are there", async ({
    expect,
  }) => {
    const alepha = Alepha.create().with(AlephaLogger).with(AlephaReactI18n);
    await alepha.start();
    const ui = (
      <AlephaContext.Provider value={alepha}>
        <Probe />
      </AlephaContext.Provider>
    );
    // The server never has them.
    expect(renderToString(ui)).not.toContain("control-phone-country");

    render(ui);
    const number = document.getElementById("p-phone") as HTMLInputElement;
    const country = () =>
      document.querySelector('[data-slot="control-phone-country"]');
    expect(country()).toBeNull();
    fireEvent.change(number, { target: { value: "0612345678" } });
    expect(number.value).toBe("0612345678");

    // As long as a loaded machine needs for a cold import: the import is what
    // this test is about, so it cannot be done ahead.
    await waitFor(() => expect(country()).not.toBeNull(), { timeout: 20_000 });
    await act(async () => {});
    expect(document.getElementById("p-phone")).toBe(number);
    expect(number.value).toBe("6 12 34 56 78");
    expect(model.currentValues.phone).toBe("+33612345678");
  }, 30_000);
});
