import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaContext } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { expectAccessible, setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { ChoiceDialog, type ChoiceDialogProps } from "../ChoiceDialog.tsx";

describe("ChoiceDialog", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (
    overrides: Partial<ChoiceDialogProps<"create" | "borrow">> = {},
  ) => {
    alepha = Alepha.create().with(AlephaReactI18n);
    await alepha.start();
    const confirmed: Array<"create" | "borrow"> = [];
    const openChanges: boolean[] = [];

    const view = render(
      <AlephaContext.Provider value={alepha}>
        <ChoiceDialog
          open={true}
          onOpenChange={(next) => openChanges.push(next)}
          title="Add a machine"
          description="Create a new machine or borrow an existing one."
          onConfirm={(choice) => {
            confirmed.push(choice);
          }}
          choices={[
            {
              value: "create",
              title: "Create new",
              description: "Enrol a fresh server.",
              confirmLabel: "Create",
              content: <div data-testid="panel-create">Create form</div>,
            },
            {
              value: "borrow",
              title: "Borrow existing",
              description: "Pick from another project.",
              confirmLabel: "Borrow",
              content: <div data-testid="panel-borrow">Borrow picker</div>,
            },
          ]}
          {...overrides}
        />
      </AlephaContext.Provider>,
    );

    return { view, confirmed, openChanges };
  };

  it("renders two mutually exclusive choice cards, switches panels via click and keyboard arrows, and confirms the active choice", async () => {
    const { confirmed } = await mount();

    const createCard = screen.getByTestId("choice-dialog-option-create");
    const borrowCard = screen.getByTestId("choice-dialog-option-borrow");

    expect(createCard.getAttribute("aria-checked")).toBe("true");
    expect(borrowCard.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByTestId("panel-create")).toBeTruthy();
    expect(screen.queryByTestId("panel-borrow")).toBeNull();
    expect(screen.getByTestId("choice-dialog-confirm").textContent).toBe(
      "Create",
    );

    // Arrow key switches to the second choice.
    fireEvent.keyDown(createCard, { key: "ArrowRight" });
    expect(borrowCard.getAttribute("aria-checked")).toBe("true");
    expect(screen.getByTestId("panel-borrow")).toBeTruthy();
    expect(screen.queryByTestId("panel-create")).toBeNull();
    expect(screen.getByTestId("choice-dialog-confirm").textContent).toBe(
      "Borrow",
    );

    fireEvent.click(screen.getByTestId("choice-dialog-confirm"));
    expect(confirmed).toEqual(["borrow"]);

    // Clicking back selects the first choice.
    fireEvent.click(createCard);
    expect(createCard.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByTestId("choice-dialog-confirm"));
    expect(confirmed).toEqual(["borrow", "create"]);
  });

  it("defaults to the enabled choice when the first choice is disabled and prevents switching to it", async () => {
    await mount({
      choices: [
        {
          value: "create",
          title: "Create new",
          disabled: true,
          disabledReason: "Requires machine:create",
          content: <div data-testid="panel-create">Create form</div>,
        },
        {
          value: "borrow",
          title: "Borrow existing",
          confirmLabel: "Borrow",
          content: <div data-testid="panel-borrow">Borrow picker</div>,
        },
      ],
    });

    const createCard = screen.getByTestId("choice-dialog-option-create");
    const borrowCard = screen.getByTestId("choice-dialog-option-borrow");

    expect(createCard.hasAttribute("disabled")).toBe(true);
    expect(createCard.textContent).toContain("Requires machine:create");
    expect(borrowCard.getAttribute("aria-checked")).toBe("true");
    expect(screen.getByTestId("panel-borrow")).toBeTruthy();

    // Arrow key does not move to disabled choice.
    fireEvent.keyDown(borrowCard, { key: "ArrowLeft" });
    expect(borrowCard.getAttribute("aria-checked")).toBe("true");
  });

  it("uses @alepha/ui surface tokens and passes axe accessibility checks", async () => {
    await mount();

    const createCard = screen.getByTestId("choice-dialog-option-create");
    const borrowCard = screen.getByTestId("choice-dialog-option-borrow");
    expect(createCard.className).toContain("bg-hover");
    expect(borrowCard.className).toContain("bg-card");
    expect(borrowCard.className).toContain("hover:bg-hover-weak");
    expect(createCard.className).not.toContain("bg-accent");
    expect(borrowCard.className).not.toContain("bg-accent");

    await expectAccessible(screen.getByTestId("choice-dialog"));
  });
});
