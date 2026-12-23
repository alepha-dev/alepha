import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Alepha, z } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { AdminParametersEditorForm } from "../AdminParametersEditorForm.tsx";

/**
 * The editor says what was edited until it is saved, not until the save
 * dialog opens (#Q6245).
 */
describe("AdminParametersEditorForm", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async () => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaReact)
      .with(AlephaReactI18n);
    await alepha.start();
    const saved: unknown[] = [];
    const schema = z.object({ open: z.boolean() });
    const initial = { open: true };
    render(
      <AlephaContext.Provider value={alepha}>
        <AdminParametersEditorForm
          name="app.gate"
          schema={schema}
          initial={initial}
          defaultValue={{ open: true }}
          onSubmit={async (content) => {
            saved.push(content);
          }}
          onFactoryReset={() => {}}
          onExport={() => {}}
        />
      </AlephaContext.Provider>,
    );
    return saved;
  };

  const click = (element: Element) =>
    act(async () => {
      fireEvent.click(element);
    });

  it("keeps the edit when the save dialog is dismissed, then saves it", async () => {
    const saved = await mount();
    const save = screen.getByRole("button", { name: "Save new version" });
    const factoryReset = () =>
      screen.queryByRole("button", { name: "Factory reset" });
    expect(factoryReset()).toBeTruthy();

    await click(screen.getByRole("switch"));
    expect(screen.getByText("Default On")).toBeTruthy();
    expect(screen.getByText("1 unsaved change")).toBeTruthy();
    expect(factoryReset()).toBeNull();

    await click(save);
    const cancel = await waitFor(() =>
      screen.getByRole("button", { name: "Cancel" }),
    );
    await click(cancel);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByText("1 unsaved change")).toBeTruthy();
    expect(save.hasAttribute("disabled")).toBe(false);

    await click(save);
    const dialog = await waitFor(() => screen.getByRole("dialog"));
    await click(
      [...dialog.querySelectorAll("button")].find(
        (it) => it.textContent === "Save new version",
      )!,
    );

    await waitFor(() => expect(saved).toEqual([{ open: false }]));
    await waitFor(() =>
      expect(screen.queryByText("1 unsaved change")).toBeNull(),
    );
    expect(screen.getByText("Default On")).toBeTruthy();
    expect(factoryReset()).toBeTruthy();
  });
});
