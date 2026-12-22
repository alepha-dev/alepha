import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Alepha, z } from "alepha";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext } from "alepha/react";
import { useForm } from "alepha/react/form";
import { AlephaReactI18n } from "alepha/react/i18n";
import { describe, expect, it } from "vitest";

import { AutoForm } from "../AutoForm.tsx";

/**
 * A list of objects that each hold a list of their own is drawn as tabs. The
 * inner list keeps its rows in state, so without a key per item the first
 * tab's rows stayed on screen under the second, and an edit wrote them there.
 */
describe("ControlArray nested in tabs", () => {
  const schema = z.object({
    jobs: z.array(
      z.object({
        key: z.string(),
        tags: z.array(z.string().regex(/^[A-Z]+$/)).optional(),
        // Optional, as a nested list usually is: it once rendered nothing.
        steps: z.array(z.object({ run: z.string().min(1) })).optional(),
      }),
    ),
  });

  const mount = async (runs: string[], tags?: string[]) => {
    const alepha = Alepha.create().with(AlephaLogger).with(AlephaReactI18n);
    await alepha.start();
    const submitted: unknown[] = [];
    const Probe = () => {
      const form = useForm({
        schema,
        initialValues: {
          jobs: runs.map((run, i) => ({
            key: `job${i}`,
            ...(tags ? { tags } : {}),
            steps: [{ run }],
          })),
        },
        handler: (values) => {
          submitted.push(values);
        },
      });
      return (
        <AutoForm
          form={form}
          submitLabel="Save"
          fields={{
            jobs: {
              label: "Jobs",
              arrayProps: {
                columns: 2,
                renderTabName: (_i, value) => (value as { key: string }).key,
                controlProps: {
                  tags: { label: "Tags", createNewEntry: true },
                  steps: {
                    label: "Steps",
                    arrayProps: {
                      controlProps: { run: { label: "Command" } },
                    },
                  },
                },
              },
            },
          }}
        />
      );
    };
    render(
      <AlephaContext.Provider value={alepha}>
        <Probe />
      </AlephaContext.Provider>,
    );
    return submitted;
  };

  const command = () => screen.getByLabelText<HTMLInputElement>(/^Command/);

  it("shows and saves each tab's own rows", async () => {
    const submitted = await mount(["build it", "test it"]);
    await waitFor(() => expect(command().value).toBe("build it"));

    fireEvent.click(screen.getByRole("button", { name: "job1" }));
    await waitFor(() => expect(command().value).toBe("test it"));
    fireEvent.change(command(), { target: { value: "test it all" } });

    fireEvent.click(screen.getByRole("button", { name: "job0" }));
    await waitFor(() => expect(command().value).toBe("build it"));

    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(submitted).toEqual([
        {
          jobs: [
            { key: "job0", steps: [{ run: "build it" }] },
            { key: "job1", steps: [{ run: "test it all" }] },
          ],
        },
      ]),
    );
  });

  it("opens the tab that holds the refused field", async () => {
    const submitted = await mount(["build it", ""]);
    await waitFor(() => expect(command().value).toBe("build it"));

    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(command().value).toBe(""));
    expect(command().getAttribute("aria-invalid")).toBe("true");
    expect(submitted).toEqual([]);
  });

  it("still shows a tab once a reset shortened the list", async () => {
    await mount(["build it"]);
    await waitFor(() => expect(command().value).toBe("build it"));

    fireEvent.click(screen.getAllByRole("button", { name: "Add" })[0]!);
    await waitFor(() => expect(screen.queryByLabelText(/^Command/)).toBeNull());

    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    await waitFor(() => expect(command().value).toBe("build it"));
  });

  it("names the refused entry of a list of tags under its field", async () => {
    const submitted = await mount(["build it"], ["GOOD", "bad"]);
    await waitFor(() => expect(command().value).toBe("build it"));

    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.getByText(/^bad: /)).toBeTruthy());
    expect(submitted).toEqual([]);
  });
});
