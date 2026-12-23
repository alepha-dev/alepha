import { fireEvent, render, screen } from "@testing-library/react";
import { Alepha, z } from "alepha";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext } from "alepha/react";
import { useForm } from "alepha/react/form";
import { AlephaReactI18n } from "alepha/react/i18n";
import { describe, expect, it } from "vitest";

import { AutoForm, type AutoFormProps } from "../AutoForm.tsx";

/**
 * In `layout="row"` a nested object kept its three-column grid, so each of
 * its fields drew a label and its control side by side in a third of a row,
 * and overflowed it (#Q6243).
 */
describe("AutoForm rows with nested objects", () => {
  const Probe = (props: Partial<AutoFormProps<any>>) => {
    const form = useForm({
      schema: z.object({
        name: z.string(),
        billing: z
          .object({
            company: z.string(),
            address: z.object({ city: z.string() }).meta({ title: "Address" }),
          })
          .meta({ title: "Billing" }),
        contact: z
          .object({ email: z.string() })
          .meta({ title: "Contact" })
          .optional(),
        members: z.array(z.object({ role: z.string() })),
      }),
      initialValues: { members: [{ role: "owner" }] },
      handler: () => {},
    });
    return <AutoForm form={form} layout="row" {...props} />;
  };

  const mount = async (props: Partial<AutoFormProps<any>> = {}) => {
    const alepha = Alepha.create().with(AlephaLogger).with(AlephaReactI18n);
    await alepha.start();
    return render(
      <AlephaContext.Provider value={alepha}>
        <Probe {...props} />
      </AlephaContext.Provider>,
    );
  };

  /**
   * The settings row around a control: label on the left, control on the right.
   */
  const rowOf = (label: RegExp) =>
    screen.getByLabelText(label).closest(".sm\\:grid");

  it("draws each nested field as a row, at any depth", async () => {
    const { container } = await mount();

    for (const label of [/^Name/, /^Company/, /^City/]) {
      expect(rowOf(label), String(label)).toBeTruthy();
    }
    expect(container.querySelector(".grid-cols-12")).toBeNull();
  });

  it("names each nested object on a heading row", async () => {
    await mount();

    expect(screen.getByRole("group", { name: "Billing" })).toBeTruthy();
    expect(
      screen
        .getByRole("group", { name: "Billing" })
        .contains(screen.getByRole("group", { name: "Address" })),
    ).toBe(true);
  });

  it("adds an optional object from its heading, and gives it rows", async () => {
    await mount();

    fireEvent.click(screen.getByRole("button", { name: "Add Contact" }));

    await screen.findByLabelText(/^Email/);
    expect(rowOf(/^Email/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Remove Contact" })).toBeTruthy();
  });

  it("titles a group that is one required object above its card", async () => {
    await mount({ groups: [{ fields: ["billing"] }] });

    const title = screen.getByText("Billing");
    expect(title.closest(".divide-y")).toBeNull();
    // Once: not on a heading row inside the card as well.
    expect(screen.getAllByText("Billing")).toHaveLength(1);
    expect(rowOf(/^Company/)).toBeTruthy();
  });

  it("keeps the items of a list as small stacked forms", async () => {
    await mount();

    expect(rowOf(/^Role/)).toBeNull();
  });

  it("leaves the stacked layout on its grid", async () => {
    const { container } = await mount({ layout: "stack" });

    expect(rowOf(/^Company/)).toBeNull();
    expect(container.querySelector(".grid-cols-12")).toBeTruthy();
  });
});
