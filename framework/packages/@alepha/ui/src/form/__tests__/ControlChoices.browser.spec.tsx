import { fireEvent, render, screen } from "@testing-library/react";
import { Alepha, z } from "alepha";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext } from "alepha/react";
import { useForm } from "alepha/react/form";
import { AlephaReactI18n } from "alepha/react/i18n";
import { setupJsdomMocks } from "alepha/testing/react";
import type { ReactNode } from "react";
import { beforeAll, describe, expect, it } from "vitest";

import { Control } from "../Control.tsx";

/**
 * The field shapes a downstream app reached for and the kit did not have
 * (#Q2760):
 *
 * - a boolean switch draws no required marker: it always holds a value;
 * - `checkboxes` renders a multi-choice as one checkbox per option, every
 *   option visible, the value an array in the options' order;
 * - `month` is a month picker whose value is `YYYY-MM`;
 * - `accept` reaches the file input.
 */
describe("Control choices", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  const mount = async (ui: ReactNode) => {
    const alepha = Alepha.create().with(AlephaLogger).with(AlephaReactI18n);
    await alepha.start();
    return render(
      <AlephaContext.Provider value={alepha}>{ui}</AlephaContext.Provider>,
    );
  };

  it("draws no required marker on a boolean switch", async () => {
    const Probe = () => {
      const form = useForm({
        schema: z.object({ mine: z.boolean() }),
        initialValues: { mine: false },
        handler: () => {},
      });
      return <Control input={form.input.mine} label="Mine" switch />;
    };
    const ui = await mount(<Probe />);

    expect(ui.container.textContent).not.toContain("*");
    expect(screen.getByRole("switch")).toBeTruthy();
  });

  it("renders a multi-choice as checkboxes, kept in the options' order", async () => {
    let seen: unknown;
    const Probe = () => {
      const form = useForm({
        schema: z.object({ days: z.array(z.text()).optional() }),
        handler: () => {},
        onChange: (_key, value) => {
          seen = value;
        },
      });
      return (
        <Control
          input={form.input.days}
          label="Days"
          checkboxes
          items={[
            { value: "mon", label: "Monday" },
            { value: "tue", label: "Tuesday" },
            { value: "wed", label: "Wednesday" },
          ]}
        />
      );
    };
    await mount(<Probe />);

    expect(screen.getAllByRole("checkbox")).toHaveLength(3);
    fireEvent.click(screen.getByRole("checkbox", { name: "Wednesday" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Monday" }));
    expect(seen).toEqual(["mon", "wed"]);
    expect(
      screen
        .getByRole("checkbox", { name: "Monday" })
        .getAttribute("aria-checked"),
    ).toBe("true");
  });

  it("lists checkboxes with a description under each label, named by the label alone", async () => {
    let seen: unknown;
    const Probe = () => {
      const form = useForm({
        schema: z.object({ parts: z.array(z.text()).optional() }),
        handler: () => {},
        onChange: (_key, value) => {
          seen = value;
        },
      });
      return (
        <Control
          input={form.input.parts}
          label="Parts"
          checkboxes
          items={[
            {
              value: "The page",
              label: "The page",
              description: "What the reader sees",
            },
            { value: "The guide", label: "The guide" },
          ]}
        />
      );
    };
    await mount(<Probe />);

    const page = screen.getByRole("checkbox", { name: "The page" });
    expect(
      document.getElementById(page.getAttribute("aria-describedby")!)
        ?.textContent,
    ).toBe("What the reader sees");
    const guide = screen.getByRole("checkbox", { name: "The guide" });
    expect(guide.hasAttribute("aria-describedby")).toBe(false);
    fireEvent.click(screen.getByText("What the reader sees"));
    expect(seen).toEqual(["The page"]);
  });

  it("picks a month as YYYY-MM", async () => {
    let seen: unknown;
    const Probe = () => {
      const form = useForm({
        schema: z.object({ period: z.text().optional() }),
        initialValues: { period: "2026-03" },
        handler: () => {},
        onChange: (_key, value) => {
          seen = value;
        },
      });
      return (
        <Control
          input={form.input.period}
          label="Period"
          month
          inputProps={{ "aria-label": "Report month" }}
        />
      );
    };
    const ui = await mount(<Probe />);

    const trigger = screen.getByRole("button", { name: "Report month" });
    fireEvent.click(trigger);
    const may = ui.baseElement.querySelector('[data-value="2026-05"]');
    expect(may).toBeTruthy();
    fireEvent.click(may!);
    expect(seen).toBe("2026-05");
  });

  it("passes accept to the file input", async () => {
    const Probe = () => {
      const form = useForm({
        schema: z.object({ file: z.any().optional() }),
        handler: () => {},
      });
      return <Control input={form.input.file} label="CSV" file accept=".csv" />;
    };
    const ui = await mount(<Probe />);

    expect(
      ui.container.querySelector('input[type="file"]')?.getAttribute("accept"),
    ).toBe(".csv");
  });

  it("sizes a segmented field with `size`, the default staying md", async () => {
    const Probe = (props: { size?: "sm" }) => {
      const form = useForm({
        schema: z.object({ kind: z.enum(["bug", "idea"]) }),
        initialValues: { kind: "bug" as const },
        handler: () => {},
      });
      return (
        <Control
          input={form.input.kind}
          label="Kind"
          segmented
          size={props.size}
          items={["bug", "idea"]}
        />
      );
    };
    const segmented = (ui: Awaited<ReturnType<typeof mount>>) =>
      ui.container
        .querySelector('[data-slot="segmented"]')!
        .className.split(/\s+/);

    const small = await mount(<Probe size="sm" />);
    expect(segmented(small)).toContain("h-7");
    small.unmount();

    const plain = await mount(<Probe />);
    expect(segmented(plain)).not.toContain("h-7");
  });

  it("draws a segmented field of icons named by tooltips, solid, named and hooked from inputProps (#Q4567)", async () => {
    const Probe = () => {
      const form = useForm({
        schema: z.object({ kind: z.enum(["bug", "idea"]) }),
        initialValues: { kind: "bug" as const },
        handler: () => {},
      });
      return (
        <Control
          input={form.input.kind}
          label=""
          segmented
          segmentedVariant="solid"
          triggerClassName="w-auto"
          inputProps={{ "aria-label": "Kind", "data-testid": "kind" }}
          items={[
            {
              value: "bug",
              label: "Bug",
              icon: <svg data-icon="bug" />,
              tooltip: "A bug",
            },
            { value: "idea", label: "Idea", icon: <svg data-icon="idea" /> },
          ]}
        />
      );
    };
    const ui = await mount(<Probe />);
    const group = ui.getByTestId("kind");
    expect(group.getAttribute("aria-label")).toBe("Kind");
    expect(group.className.split(/\s+/)).toContain("bg-background");
    expect(group.className.split(/\s+/)).toContain("w-auto");
    expect(group.className.split(/\s+/)).not.toContain("w-full");
    expect(ui.container.querySelector("label")).toBeNull();
    const [bug, idea] = screen.getAllByRole("radio");
    // With a tooltip: the icon alone, named by it.
    expect(bug!.getAttribute("aria-label")).toBe("A bug");
    expect(bug!.textContent).toBe("");
    // Without: the icon beside its label, as before.
    expect(idea!.textContent).toBe("Idea");
  });
});
