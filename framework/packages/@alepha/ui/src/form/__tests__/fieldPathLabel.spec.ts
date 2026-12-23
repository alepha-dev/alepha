import { z } from "alepha";
import { describe, expect, it } from "vitest";

import { fieldPathLabel } from "../fieldPathLabel.ts";

/**
 * The list of errors named a nested field by its JSON pointer
 * (`/address/city`), which is nowhere on the screen (#Q6240).
 */
describe("fieldPathLabel", () => {
  const schema = z.object({
    address: z
      .object({ city: z.string(), postalCode: z.string() })
      .meta({ title: "Billing address" })
      .optional(),
    members: z.array(z.object({ email: z.string() })),
  });
  // `tr` echoes a missing key, as the provider does.
  const tr = (key: string) => (key === "form.address.city" ? "Ville" : key);
  const label = (path: string, options = {}) =>
    fieldPathLabel({ schema, path, tr, ...options });

  it("joins the label of each level", () => {
    expect(label("/address/postalCode")).toBe("Billing address, Postal Code");
  });

  it("counts array items from one", () => {
    expect(label("/members/1/email")).toBe("Members 2, Email");
  });

  it("reads the dictionary, then the caller's own label first", () => {
    expect(label("/address/city", { i18nPrefix: "form" })).toBe(
      "Billing address, Ville",
    );
    expect(
      label("/address/city", {
        i18nPrefix: "form",
        propsOf: () => ({
          label: "Address",
          objectProps: { controlProps: { city: { label: "Town" } } },
        }),
      }),
    ).toBe("Address, Town");
  });

  it("is empty for the form itself", () => {
    expect(label("")).toBe("");
  });
});
