import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Alepha, z } from "alepha";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext } from "alepha/react";
import { useForm } from "alepha/react/form";
import { AlephaReactI18n } from "alepha/react/i18n";
import { describe, expect, it } from "vitest";

import { AutoForm } from "../AutoForm.tsx";

/**
 * `ControlArray` builds the inputs of a row itself, and gave an object among
 * them no inputs for its own fields: the group was drawn empty.
 */
describe("ControlArray with an object in its items", () => {
  const schema = z.object({
    people: z.array(
      z.object({
        name: z.string(),
        address: z
          .object({
            city: z.string().min(1),
            country: z.string().default("FR"),
            geo: z.object({ zone: z.string() }).optional(),
            phones: z.array(z.object({ line: z.string() })).optional(),
          })
          .optional(),
      }),
    ),
  });

  const mount = async (people: unknown[]) => {
    const alepha = Alepha.create().with(AlephaLogger).with(AlephaReactI18n);
    await alepha.start();
    const submitted: unknown[] = [];
    const Probe = () => {
      const form = useForm({
        schema,
        initialValues: { people } as never,
        handler: (values) => {
          submitted.push(values);
        },
      });
      return <AutoForm form={form} submitLabel="Save" />;
    };
    render(
      <AlephaContext.Provider value={alepha}>
        <Probe />
      </AlephaContext.Provider>,
    );
    return submitted;
  };

  const field = (label: RegExp) =>
    screen.getByLabelText<HTMLInputElement>(label);
  const type = (label: RegExp, value: string) =>
    fireEvent.change(field(label), { target: { value } });
  const save = () =>
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

  const full = (city: string, zone: string) => ({
    name: "Ann",
    address: { city, country: "BE", geo: { zone }, phones: [{ line: "1" }] },
  });

  it("shows and submits the object's fields, one level deeper too", async () => {
    const submitted = await mount([full("Ghent", "north")]);
    await waitFor(() => expect(field(/^City/).value).toBe("Ghent"));
    expect(field(/^Zone/).value).toBe("north");
    expect(field(/^Line/).value).toBe("1");

    type(/^City/, "Liege");
    await waitFor(() => expect(field(/^City/).value).toBe("Liege"));
    type(/^Zone/, "south");
    await waitFor(() => expect(field(/^Zone/).value).toBe("south"));
    type(/^Line/, "2");
    await waitFor(() => expect(field(/^Line/).value).toBe("2"));

    save();
    await waitFor(() =>
      expect(submitted).toEqual([
        {
          people: [
            {
              name: "Ann",
              address: {
                city: "Liege",
                country: "BE",
                geo: { zone: "south" },
                phones: [{ line: "2" }],
              },
            },
          ],
        },
      ]),
    );
  });

  it("keeps each row's object to itself, and follows a reset", async () => {
    await mount([full("Ghent", "north"), full("Paris", "east")]);
    await waitFor(() => expect(field(/^City/).value).toBe("Ghent"));
    type(/^Zone/, "south");
    await waitFor(() => expect(field(/^Zone/).value).toBe("south"));

    fireEvent.click(screen.getByRole("button", { name: /#2$/ }));
    await waitFor(() => expect(field(/^City/).value).toBe("Paris"));
    expect(field(/^Zone/).value).toBe("east");

    fireEvent.click(screen.getByRole("button", { name: /#1$/ }));
    await waitFor(() => expect(field(/^Zone/).value).toBe("south"));

    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    await waitFor(() => expect(field(/^Zone/).value).toBe("north"));
  });

  it("starts an absent object with its defaults, removes it and puts it back", async () => {
    const submitted = await mount([{ name: "Ann" }]);
    await waitFor(() => expect(field(/^Name/).value).toBe("Ann"));
    expect(screen.queryByLabelText(/^City/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Add Address" }));
    await waitFor(() => expect(field(/^Country/).value).toBe("FR"));

    const remove = () =>
      fireEvent.click(screen.getByRole("button", { name: "Remove Address" }));
    type(/^City/, "Ghent");
    await waitFor(() => expect(field(/^City/).value).toBe("Ghent"));
    remove();
    await waitFor(() => expect(screen.queryByLabelText(/^City/)).toBeNull());

    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(field(/^City/).value).toBe("Ghent"));
    expect(field(/^Country/).value).toBe("FR");
    remove();
    await waitFor(() => expect(screen.queryByLabelText(/^City/)).toBeNull());

    save();
    await waitFor(() =>
      expect(submitted).toEqual([{ people: [{ name: "Ann" }] }]),
    );
  });

  it("shows a refused field of the object under that field", async () => {
    const submitted = await mount([full("", "north")]);
    await waitFor(() => expect(field(/^City/).value).toBe(""));
    save();
    await waitFor(() =>
      expect(field(/^City/).getAttribute("aria-invalid")).toBe("true"),
    );
    expect(submitted).toEqual([]);
  });
});
