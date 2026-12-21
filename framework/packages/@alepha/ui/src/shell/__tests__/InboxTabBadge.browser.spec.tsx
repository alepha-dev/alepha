import { act, render, waitFor } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactHead } from "alepha/react/head";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import type { ReactNode } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { ButtonInbox } from "../ButtonInbox.tsx";
import { InboxTabBadge } from "../InboxTabBadge.tsx";
import { inboxUnreadAtom } from "../inboxUnreadAtom.ts";

/**
 * The server side as a fake registry: `available` is `countInbox.can()`.
 */
class Links extends LinkProvider {
  public available = true;
  public unread = 3;

  override client(): any {
    return new Proxy({} as Record<string, unknown>, {
      get: (_target, key: string) => {
        const action: any =
          key === "countInbox"
            ? async () => ({ unread: this.unread })
            : key === "listInbox"
              ? async () => ({ items: [], unreadCount: this.unread })
              : async () => ({});
        action.can = () => this.available;
        return action;
      },
    });
  }
}

describe("inbox tab badge", () => {
  const restores: Array<() => void> = [];

  /**
   * jsdom has no canvas and loads no image: both are stubbed, and restored.
   */
  const stub = (target: object, key: string, value: unknown) => {
    const previous = Object.getOwnPropertyDescriptor(target, key);
    Object.defineProperty(target, key, {
      value,
      configurable: true,
      writable: true,
    });
    restores.push(() => {
      if (previous) {
        Object.defineProperty(target, key, previous);
      } else {
        delete (target as Record<string, unknown>)[key];
      }
    });
  };

  beforeAll(() => {
    setupJsdomMocks();
  });

  beforeEach(() => {
    document.head.innerHTML = '<link rel="icon" href="/favicon.png">';
    document.title = "Acme";
    const context = new Proxy({}, { get: () => () => undefined });
    stub(HTMLCanvasElement.prototype, "getContext", () => context);
    stub(
      HTMLCanvasElement.prototype,
      "toDataURL",
      () => "data:image/png;base64,QkFER0U=",
    );
    class FakeImage {
      public onload?: () => void;
      public set src(_: string) {
        setTimeout(() => this.onload?.());
      }
    }
    stub(window, "Image", FakeImage);
  });

  afterEach(() => {
    while (restores.length) {
      restores.pop()?.();
    }
  });

  const mount = async (
    element: ReactNode,
    configure?: (links: Links, alepha: Alepha) => void,
    options: { head?: boolean } = {},
  ) => {
    const alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: Links })
      .with(AlephaReact);
    if (options.head !== false) {
      alepha.with(AlephaReactHead);
    }
    const links = alepha.inject(Links);
    await alepha.start();
    configure?.(links, alepha);
    const view = render(
      <AlephaContext.Provider value={alepha}>{element}</AlephaContext.Provider>,
    );
    return { view, links, alepha };
  };

  const badgedIcon = () =>
    document.head.querySelector("link[data-alepha-tab-badge]");

  it("puts the bell's unread count on the tab title and favicon", async () => {
    await mount(<ButtonInbox />);

    await waitFor(() => expect(document.title).toBe("(3) Acme"));
    await waitFor(() => expect(badgedIcon()).not.toBeNull());
    expect(document.head.querySelector('link[href="/favicon.png"]')).toBeNull();
  });

  it("follows the atom, and clears at zero and when unknown", async () => {
    const { alepha } = await mount(<ButtonInbox />);
    await waitFor(() => expect(document.title).toBe("(3) Acme"));

    act(() => {
      alepha.store.set(inboxUnreadAtom, { count: 12 });
    });
    expect(document.title).toBe("(12) Acme");

    act(() => {
      alepha.store.set(inboxUnreadAtom, { count: 0 });
    });
    expect(document.title).toBe("Acme");
    expect(badgedIcon()).toBeNull();
    expect(
      document.head.querySelector('link[href="/favicon.png"]'),
    ).not.toBeNull();

    act(() => {
      alepha.store.set(inboxUnreadAtom, { count: 4 });
    });
    expect(document.title).toBe("(4) Acme");
    act(() => {
      alepha.store.set(inboxUnreadAtom, {});
    });
    expect(document.title).toBe("Acme");
  });

  it("registers nothing with tabBadge={false}", async () => {
    const { view } = await mount(<ButtonInbox tabBadge={false} />);

    await waitFor(() =>
      expect(view.getByTestId("inbox-badge").textContent).toBe("3"),
    );
    expect(document.title).toBe("Acme");
  });

  it("registers nothing when the inbox is not available", async () => {
    await mount(<ButtonInbox />, (links, alepha) => {
      links.available = false;
      alepha.store.set(inboxUnreadAtom, { count: 5 });
    });

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(document.title).toBe("Acme");
  });

  it("never shadows a root InboxTabBadge when opted out", async () => {
    const { view } = await mount(
      <>
        <InboxTabBadge formatTitle={(title, count) => `${title} • ${count}`} />
        <ButtonInbox tabBadge={false} />
      </>,
    );

    await waitFor(() =>
      expect(view.getByTestId("inbox-badge").textContent).toBe("3"),
    );
    expect(document.title).toBe("Acme • 3");
  });

  it("takes custom badge options", async () => {
    await mount(
      <ButtonInbox
        tabBadge={{ faviconMode: "none", formatTitle: (t, c) => `[${c}] ${t}` }}
      />,
    );

    await waitFor(() => expect(document.title).toBe("[3] Acme"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(badgedIcon()).toBeNull();
  });

  it("renders the bell without AlephaReactHead registered", async () => {
    const { view } = await mount(<ButtonInbox />, undefined, { head: false });

    await waitFor(() =>
      expect(view.getByTestId("inbox-badge").textContent).toBe("3"),
    );
    expect(document.title).toBe("Acme");
  });
});
