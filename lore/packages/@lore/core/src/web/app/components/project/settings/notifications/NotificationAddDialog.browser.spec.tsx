import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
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

import type { ProjectEventCatalogEntry } from "../../../../../../api/schemas/projectEventCatalogEntrySchema.ts";
import { I18n } from "../../../../services/I18n.ts";
import NotificationAddDialog from "./NotificationAddDialog.tsx";

const ME = "member:00000000-0000-4000-8000-000000000007";
const OTHER = "member:00000000-0000-4000-8000-000000000008";

class FakeLinkProvider extends LinkProvider {
  public saved: Array<Record<string, unknown>> = [];

  override client(): any {
    return new Proxy(
      {},
      {
        get: (_target, prop: string) => async (input: any) => {
          if (prop === "setSubscription") this.saved.push(input.body);
          return {};
        },
      },
    );
  }
}

/**
 * The phone asks for its permission when the reader turns push on for
 * themself, and only then (#Q6075).
 */
describe("NotificationAddDialog", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });
  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const show = async (options: { personal?: boolean } = {}) => {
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
        <NotificationAddDialog
          open
          onOpenChange={() => {}}
          projectId={1}
          catalog={[
            {
              name: "release.published",
              resource: "release",
              available: true,
              personal: options.personal,
            } as ProjectEventCatalogEntry,
          ]}
          targets={[
            { value: ME, label: "Me" },
            { value: OTHER, label: "Sam" },
            { value: "channel:c1", label: "Team Discord" },
          ]}
          me={ME}
          manage
          filters={{}}
          invalidates={["subscriptions"]}
        />
      </AlephaContext.Provider>,
    );
    return { wanted: () => wanted };
  };

  // Out of the accessibility tree while its list is open, and the first of
  // two then: the list has a search box of the same name.
  const channels = () =>
    screen.queryAllByRole("combobox", { name: /Channels/, hidden: true })[0] ??
    null;
  const toggle = async (name: string) => {
    fireEvent.keyDown(channels()!, { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name }));
  };
  const notify = async (name: string) => {
    fireEvent.keyDown(await screen.findByRole("combobox", { name: "Notify" }), {
      key: "ArrowDown",
    });
    fireEvent.click(await screen.findByRole("option", { name }));
  };

  const turnPushOnAndSave = async () => {
    const form = await waitFor(() => {
      const it = document.querySelector<HTMLFormElement>(
        '[data-testid="notification-form"]',
      );
      if (!it) throw new Error("no form yet");
      return it;
    });
    await toggle("Push");
    await waitFor(() => {
      if (!channels()?.textContent?.includes("Push")) {
        throw new Error("not picked yet");
      }
    });
    fireEvent.submit(form);
    const fake = alepha!.inject(FakeLinkProvider);
    await waitFor(() => {
      if (fake.saved.length === 0) throw new Error("not saved yet");
    });
    return fake.saved[0]!;
  };

  it("asks the phone when the Who field names the reader", async ({
    expect,
  }) => {
    const { wanted } = await show();
    const body = await turnPushOnAndSave();
    expect(body.channels).toEqual(["inapp", "push"]);
    expect(body.memberId).toBe(ME.slice("member:".length));
    expect(wanted()).toBe(1);
  });

  it("asks the phone for a personal event", async ({ expect }) => {
    const { wanted } = await show({ personal: true });
    const body = await turnPushOnAndSave();
    expect(body.memberId).toBeUndefined();
    expect(wanted()).toBe(1);
  });

  it("leaves this phone alone when somebody else is notified", async ({
    expect,
  }) => {
    const { wanted } = await show();
    await notify("Sam");
    const body = await turnPushOnAndSave();
    expect(body.memberId).toBe(OTHER.slice("member:".length));
    expect(body.channels).toEqual(["inapp", "push"]);
    expect(wanted()).toBe(0);
  });

  it("needs one way for a member, and offers none for a channel (#Q6807)", async ({
    expect,
  }) => {
    await show();
    const save =
      await screen.findByTestId<HTMLButtonElement>("notification-save");
    expect(save.disabled).toBe(false);
    await toggle("Inbox");
    await waitFor(() => expect(save.disabled).toBe(true));
    await notify("Team Discord");
    await waitFor(() => expect(channels()).toBeNull());
    expect(save.disabled).toBe(false);
  });
});
