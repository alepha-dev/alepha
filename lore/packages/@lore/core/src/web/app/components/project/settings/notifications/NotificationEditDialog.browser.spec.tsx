import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import { I18n } from "../../../../services/I18n.ts";
import NotificationEditDialog from "./NotificationEditDialog.tsx";
import type { NotificationTableRow } from "./notificationTableRow.ts";

class FakeLinkProvider extends LinkProvider {
  public saved: Array<{ params: unknown; body: unknown }> = [];

  override client(): any {
    return new Proxy(
      {},
      {
        get: (_target, prop: string) => async (input: any) => {
          if (prop === "setSubscriptionChannels") this.saved.push(input);
          return {};
        },
      },
    );
  }
}

/**
 * Edit starts from how the row tells its member, and sends the ways alone
 * (#Q6133).
 */
describe("NotificationEditDialog", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });
  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const show = async (mine: boolean) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(I18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    let wanted = 0;
    alepha.events.on("lore:push:wanted", () => {
      wanted++;
    });
    render(
      <AlephaContext.Provider value={alepha}>
        <NotificationEditDialog
          open
          onOpenChange={() => {}}
          projectId={1}
          row={
            {
              id: "row",
              eventLabel: "You are mentioned",
              recipientLabel: "Me",
              mine,
              how: ["inapp"],
            } as NotificationTableRow
          }
          invalidates={["subscriptions"]}
        />
      </AlephaContext.Provider>,
    );
    const form = await waitFor(() => {
      const it = document.querySelector<HTMLFormElement>(
        '[data-testid="notification-edit-form"]',
      );
      if (!it) throw new Error("no form yet");
      return it;
    });
    const channels = within(form).getByRole("combobox", { name: /Channels/ });
    return {
      form,
      channels,
      // Picks or unpicks one way.
      toggle: async (name: string) => {
        if (!screen.queryByRole("option", { name })) {
          fireEvent.keyDown(channels, { key: "ArrowDown" });
        }
        fireEvent.click(await screen.findByRole("option", { name }));
      },
      wanted: () => wanted,
      saved: () => alepha!.inject(FakeLinkProvider).saved,
    };
  };

  it("adds the phone to the reader's own row, and asks this phone", async ({
    expect,
  }) => {
    const it = await show(true);
    expect(it.form.querySelector('[role="switch"]')).toBeNull();
    expect(it.channels.textContent).toContain("Inbox");
    expect(it.channels.textContent).not.toContain("Push");

    await it.toggle("Push");
    await waitFor(() => expect(it.channels.textContent).toContain("Push"));
    fireEvent.submit(it.form);
    await waitFor(() => expect(it.saved()).toHaveLength(1));
    expect(it.saved()[0]).toEqual({
      params: { projectId: 1, id: "row" },
      body: { channels: ["inapp", "push"] },
    });
    expect(it.wanted()).toBe(1);
  });

  it("leaves this phone alone for another member's row", async ({ expect }) => {
    const it = await show(false);
    await it.toggle("Push");
    await waitFor(() => expect(it.channels.textContent).toContain("Push"));
    fireEvent.submit(it.form);
    await waitFor(() => expect(it.saved()).toHaveLength(1));
    expect(it.wanted()).toBe(0);
  });

  it("cannot be saved with no way left: that is Stop", async ({ expect }) => {
    const it = await show(true);
    const save = document.querySelector<HTMLButtonElement>(
      '[data-testid="notification-edit-save"]',
    )!;
    expect(save.disabled).toBe(false);
    await it.toggle("Inbox");
    await waitFor(() => expect(save.disabled).toBe(true));
  });
});
