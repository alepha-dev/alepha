import {
  ButtonInbox,
  inboxUnreadAtom,
  NotificationChime,
  type NotificationChimePlayOptions,
} from "@alepha/ui/shell";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact, QueryCache } from "alepha/react";
import { AlephaReactHead } from "alepha/react/head";
import { currentUserAtom } from "alepha/security";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import type { ReactNode } from "react";
import { afterEach, beforeAll, beforeEach, describe, it } from "vitest";

import { INBOX_CHANGED } from "../../../api/schemas/inboxFeedFrameSchema.ts";
import { virtualClientFake } from "../../../testing/virtualClientFake.ts";
import { MemberFeedHub } from "../services/MemberFeedHub.ts";
import { NotificationSoundPreference } from "../services/NotificationSoundPreference.ts";
import InboxUnreadFeed from "./InboxUnreadFeed.tsx";
import MemberFeedConnection from "./MemberFeedConnection.tsx";

const server = { unread: 3, countCalls: 0 };

class FakeLinkProvider extends LinkProvider {
  override client(): any {
    return virtualClientFake({
      countInbox: async () => {
        server.countCalls++;
        return { unread: server.unread };
      },
      listInbox: async () => ({ items: [], unreadCount: server.unread }),
    });
  }
}

/**
 * The chime, recorded instead of played.
 */
class RecordingChime extends NotificationChime {
  public plays: NotificationChimePlayOptions[] = [];

  public override async play(
    options: NotificationChimePlayOptions = {},
  ): Promise<boolean> {
    this.plays.push(options);
    return true;
  }
}

/**
 * The inbox's live unread count at the layout's root (#Q5650): seeded on a
 * cold load whatever the page, moved by `inbox.changed` frames in a hidden
 * tab too, read again on reconnect, and forgotten on sign-out.
 */
describe("InboxUnreadFeed", () => {
  let alepha: Alepha | undefined;
  let hidden = false;
  const restores: Array<() => void> = [];

  beforeAll(() => {
    setupJsdomMocks();
  });

  beforeEach(() => {
    server.unread = 3;
    server.countCalls = 0;
    hidden = false;
    const previous = Object.getOwnPropertyDescriptor(document, "hidden");
    Object.defineProperty(document, "hidden", {
      configurable: true,
      get: () => hidden,
    });
    restores.push(() => {
      if (previous) {
        Object.defineProperty(document, "hidden", previous);
      } else {
        delete (document as unknown as Record<string, unknown>).hidden;
      }
    });
    document.head.innerHTML = "";
    document.title = "Lore";
  });

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
    while (restores.length) {
      restores.pop()?.();
    }
  });

  const mount = async (
    element: ReactNode,
    configure?: (alepha: Alepha) => void,
  ) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactHead)
      .with(MemberFeedHub)
      .with({ provide: NotificationChime, use: RecordingChime });
    alepha.inject(NotificationSoundPreference);
    await alepha.start();
    configure?.(alepha);
    const app = alepha;
    render(
      <AlephaContext.Provider value={app}>{element}</AlephaContext.Provider>,
    );
    return {
      alepha: app,
      hub: app.inject(MemberFeedHub),
      unread: () => app.store.get(inboxUnreadAtom)?.count,
    };
  };

  const frame = (unreadCount: number) => ({
    kind: INBOX_CHANGED,
    data: { unreadCount, action: "created" },
  });

  it("seeds the count and the tab badge on a page without a bell", async ({
    expect,
  }) => {
    const { unread } = await mount(<InboxUnreadFeed />);

    await waitFor(() => expect(unread()).toBe(3));
    expect(document.title).toBe("(3) Lore");
    expect(server.countCalls).toBe(1);
  });

  it("reads nothing when a loader already seeded the count", async ({
    expect,
  }) => {
    await mount(<InboxUnreadFeed />, (app) =>
      app.store.set(inboxUnreadAtom, { count: 0 }),
    );

    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(server.countCalls).toBe(0);
    expect(document.title).toBe("Lore");
  });

  it("shares one count read with a bell that opts out of the badge", async ({
    expect,
  }) => {
    const { unread } = await mount(
      <>
        <InboxUnreadFeed />
        <ButtonInbox tabBadge={false} />
      </>,
    );

    await waitFor(() => expect(unread()).toBe(3));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(server.countCalls).toBe(1);
    expect(document.title).toBe("(3) Lore");
  });

  it("takes a frame's total at once, in a hidden tab too, without a request", async ({
    expect,
  }) => {
    const { hub, alepha, unread } = await mount(<InboxUnreadFeed />);
    await waitFor(() => expect(unread()).toBe(3));
    const queries = alepha.inject(QueryCache);
    queries.set(["dock-unread", 1], 3);
    hidden = true;

    act(() => hub.publish(frame(5)));

    expect(unread()).toBe(5);
    expect(document.title).toBe("(5) Lore");
    expect(server.countCalls).toBe(1);
    // The dock reads again only once the tab is visible.
    expect(queries.get(["dock-unread", 1])).toBeDefined();

    hidden = false;
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(queries.get(["dock-unread", 1])).toBeUndefined();

    act(() => hub.publish(frame(0)));
    expect(document.title).toBe("Lore");
  });

  it("rings for a frame marked chime, once per message across tabs, and never while this browser's sound is off (#Q5897)", async ({
    expect,
  }) => {
    const { hub, alepha } = await mount(<InboxUnreadFeed />);
    const chime = alepha.inject(NotificationChime) as RecordingChime;
    const ping = {
      kind: INBOX_CHANGED,
      data: {
        unreadCount: 4,
        action: "created",
        template: "lore:job-ping:inbox",
        href: "/acme/jobs/1",
        chime: true,
      },
    };

    act(() => hub.publish(frame(4)));
    expect(chime.plays).toEqual([]);

    // The key is the message's, not the tab's: the chime plays once for it.
    act(() => hub.publish(ping));
    expect(chime.plays).toEqual([
      { dedupeKey: "inbox:lore:job-ping:inbox:/acme/jobs/1" },
    ]);

    act(() => alepha.inject(NotificationSoundPreference).set(false));
    act(() => hub.publish(ping));
    expect(chime.plays).toHaveLength(1);
    act(() => alepha.inject(NotificationSoundPreference).set(true));
  });

  it("reads the count again on reconnect, once visible", async ({ expect }) => {
    const { hub, unread } = await mount(<InboxUnreadFeed />);
    await waitFor(() => expect(unread()).toBe(3));
    server.unread = 7;
    hidden = true;

    act(() => hub.resync());
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(unread()).toBe(3);

    hidden = false;
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await waitFor(() => expect(unread()).toBe(7));
  });

  it("forgets the count on sign-out", async ({ expect }) => {
    const { alepha, unread } = await mount(<MemberFeedConnection />, (app) => {
      app.store.set(inboxUnreadAtom, { count: 4 });
    });
    expect(alepha.store.get(currentUserAtom)).toBeUndefined();

    await waitFor(() => expect(unread()).toBeUndefined());
    expect(document.title).toBe("Lore");
  });
});
