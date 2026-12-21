import { render } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaContext } from "alepha/react";
import { act, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { useHead } from "../hooks/useHead.ts";
import { useTabBadge } from "../hooks/useTabBadge.ts";
import type { Head } from "../interfaces/Head.ts";
import type { TabBadgeOptions } from "../interfaces/TabBadge.ts";
import { $head } from "../primitives/$head.ts";
import { BrowserHeadProvider } from "../providers/BrowserHeadProvider.ts";

/**
 * The tab badge: a `(N) ` title prefix and a badged favicon, applied when the
 * head is written to the DOM. jsdom has no canvas and loads no image, so both
 * are stubbed per test (and restored), with `matchMedia`.
 */
describe("tab badge", () => {
  const restores: Array<() => void> = [];
  const drawn: string[] = [];
  let imageFails = false;
  let dark = true;
  let schemeListeners: Array<() => void> = [];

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

  const stubCanvas = () => {
    const context = new Proxy(
      {},
      {
        get: (_, name) =>
          name === "drawImage"
            ? (image: { src: string }) => drawn.push(image.src)
            : () => undefined,
        set: () => true,
      },
    );
    stub(HTMLCanvasElement.prototype, "getContext", () => context);
    stub(
      HTMLCanvasElement.prototype,
      "toDataURL",
      () => `data:image/png;base64,${btoa(drawn[drawn.length - 1] ?? "")}`,
    );
  };

  const stubImage = () => {
    class FakeImage {
      public onload?: () => void;
      public onerror?: () => void;
      public crossOrigin?: string;
      protected value = "";
      public get src() {
        return this.value;
      }
      public set src(value: string) {
        this.value = value;
        setTimeout(() => (imageFails ? this.onerror?.() : this.onload?.()));
      }
    }
    stub(window, "Image", FakeImage);
  };

  const stubMatchMedia = () => {
    stub(window, "matchMedia", (query: string) => ({
      get matches() {
        return query.includes("dark") ? dark : !dark;
      },
      addEventListener: (_: string, listener: () => void) =>
        schemeListeners.push(listener),
      removeEventListener: (_: string, listener: () => void) => {
        schemeListeners = schemeListeners.filter((it) => it !== listener);
      },
    }));
  };

  const flush = () => new Promise((resolve) => setTimeout(resolve, 5));

  const icons = () =>
    [...document.head.querySelectorAll('link[rel~="icon"]')].map((it) => ({
      href: it.getAttribute("href"),
      badge: it.hasAttribute("data-alepha-tab-badge"),
      managed: it.hasAttribute("data-alepha-head"),
      media: it.getAttribute("media"),
    }));

  const badgeSource = () => {
    const href = document.head
      .querySelector("link[data-alepha-tab-badge]")
      ?.getAttribute("href");
    return href ? atob(href.replace("data:image/png;base64,", "")) : undefined;
  };

  const addIcon = (attributes: Record<string, string>) => {
    const el = document.createElement("link");
    for (const [name, value] of Object.entries(attributes)) {
      el.setAttribute(name, value);
    }
    document.head.appendChild(el);
  };

  let alepha: Alepha;
  let provider: BrowserHeadProvider;

  beforeEach(() => {
    drawn.length = 0;
    imageFails = false;
    dark = true;
    schemeListeners = [];
    document.title = "";
    document.head.innerHTML = "";
    alepha = Alepha.create();
    provider = alepha.inject(BrowserHeadProvider);
  });

  afterEach(() => {
    while (restores.length) {
      restores.pop()?.();
    }
  });

  describe("title", () => {
    it("prefixes the count and restores the title at zero", () => {
      document.title = "Inbox";

      provider.setTabBadge(3);
      expect(document.title).toBe("(3) Inbox");

      provider.setTabBadge(0);
      expect(document.title).toBe("Inbox");
    });

    it("caps the count at 99+", () => {
      document.title = "Inbox";
      provider.setTabBadge(250);
      expect(document.title).toBe("(99+) Inbox");
    });

    it("uses a custom formatTitle", () => {
      document.title = "Inbox";
      provider.setTabBadge({
        count: 4,
        formatTitle: (title, count) => `${title} [${count}]`,
      });
      expect(document.title).toBe("Inbox [4]");
    });

    it("keeps the prefix when a head pass sets a new title", () => {
      provider.renderHead(document, { title: "Home" });
      provider.setTabBadge(2);

      provider.renderHead(document, { title: "Settings" });
      expect(document.title).toBe("(2) Settings");
      expect(provider.getHead(document).title).toBe("Settings");

      provider.clearTabBadge();
      expect(document.title).toBe("Settings");
    });

    it("survives a navigation, refreshGlobalHead and afterPages", () => {
      class Trail {
        head = $head({
          afterPages: ({ head }) => ({ title: `${head.title} · Acme` }),
        });
      }
      alepha = Alepha.create().with(Trail);
      provider = alepha.inject(BrowserHeadProvider);
      provider.setTabBadge(5);

      provider.fillAndRenderHead({
        head: {},
        layers: [{ path: "/a", route: { head: { title: "Hosts" } } }],
      });
      expect(document.title).toBe("(5) Hosts · Acme");

      provider.refreshGlobalHead();
      expect(document.title).toBe("(5) Hosts · Acme");

      provider.setTabBadge(0);
      expect(document.title).toBe("Hosts · Acme");
    });

    it("badges an empty title without losing it", () => {
      provider.setTabBadge(1);
      expect(document.title).toBe("(1)");
      provider.setTabBadge(2);
      expect(document.title).toBe("(2)");
      provider.setTabBadge(0);
      expect(document.title).toBe("");
    });

    it("adopts a title written directly while badged", () => {
      document.title = "One";
      provider.setTabBadge(1);
      document.title = "Two";

      provider.setTabBadge(2);
      expect(document.title).toBe("(2) Two");
    });

    it("never double-prefixes through useHead's functional setHead", () => {
      let setHead: (head: (previous?: Head) => Head) => void = () => {};
      const Page = () => {
        const [, set] = useHead({ title: "Quest" });
        setHead = set;
        useTabBadge(7);
        return null;
      };
      renderWith(<Page />);
      expect(document.title).toBe("(7) Quest");

      act(() => setHead((previous) => ({ title: `${previous?.title} #12` })));
      expect(document.title).toBe("(7) Quest #12");
    });
  });

  describe("favicon", () => {
    beforeEach(() => {
      stubCanvas();
      stubImage();
      stubMatchMedia();
    });

    it("swaps every icon for one badged icon and restores them at zero", async () => {
      addIcon({
        rel: "icon",
        href: "/favicon.png",
        media: "(prefers-color-scheme: dark)",
      });
      addIcon({
        rel: "icon",
        href: "/favicon-light.png",
        media: "(prefers-color-scheme: light)",
      });
      addIcon({ rel: "icon", href: "/icon-512x512.png", sizes: "512x512" });
      addIcon({ rel: "apple-touch-icon", href: "/apple.png" });

      provider.setTabBadge(3);
      await flush();

      expect(icons()).toEqual([expect.objectContaining({ badge: true })]);
      expect(badgeSource()).toBe("/favicon.png");
      expect(
        document.head.querySelector('link[rel="apple-touch-icon"]'),
      ).not.toBeNull();

      provider.setTabBadge(0);
      expect(icons().map((it) => it.href)).toEqual([
        "/favicon.png",
        "/favicon-light.png",
        "/icon-512x512.png",
      ]);
      expect(
        document.head.querySelector("link[rel=icon]")?.getAttribute("media"),
      ).toBe("(prefers-color-scheme: dark)");
    });

    it("draws over the light icon, and re-badges when the scheme changes", async () => {
      dark = false;
      addIcon({
        rel: "icon",
        href: "/favicon.png",
        media: "(prefers-color-scheme: dark)",
      });
      addIcon({
        rel: "icon",
        href: "/favicon-light.png",
        media: "(prefers-color-scheme: light)",
      });

      provider.setTabBadge(1);
      await flush();
      expect(badgeSource()).toBe("/favicon-light.png");

      dark = true;
      for (const listener of schemeListeners) {
        listener();
      }
      await flush();
      expect(badgeSource()).toBe("/favicon.png");
    });

    it("falls back to an unqualified icon", async () => {
      dark = false;
      addIcon({
        rel: "icon",
        href: "/favicon.png",
        media: "(prefers-color-scheme: dark)",
      });
      addIcon({ rel: "icon", href: "/icon-512x512.png", sizes: "512x512" });

      provider.setTabBadge(1);
      await flush();
      expect(badgeSource()).toBe("/icon-512x512.png");
    });

    it("keeps one badged icon through a reconciled navigation", async () => {
      const navigate = (href: string) =>
        provider.fillAndRenderHead({
          head: {},
          layers: [
            {
              path: "/",
              route: { head: { title: "T", link: [{ rel: "icon", href }] } },
            },
          ],
        });
      navigate("/a.png");
      provider.setTabBadge(2);
      await flush();
      expect(badgeSource()).toBe("/a.png");

      navigate("/a.png");
      await flush();
      expect(icons()).toEqual([expect.objectContaining({ badge: true })]);

      navigate("/b.png");
      await flush();
      expect(icons()).toEqual([expect.objectContaining({ badge: true })]);
      expect(badgeSource()).toBe("/b.png");

      provider.setTabBadge(0);
      expect(icons()).toEqual([
        { href: "/b.png", badge: false, managed: true, media: null },
      ]);

      navigate("/c.png");
      expect(icons().map((it) => it.href)).toEqual(["/c.png"]);
    });

    it("redraws from the new icon when a navigation changes it before the first swap", async () => {
      const navigate = (href: string) =>
        provider.fillAndRenderHead({
          head: {},
          layers: [
            {
              path: "/",
              route: { head: { title: "T", link: [{ rel: "icon", href }] } },
            },
          ],
        });
      navigate("/a.png");
      provider.setTabBadge(2);
      // The image of /a.png is still loading.
      navigate("/b.png");
      await flush();

      expect(badgeSource()).toBe("/b.png");
      expect(icons()).toEqual([expect.objectContaining({ badge: true })]);

      provider.setTabBadge(0);
      expect(icons().map((it) => it.href)).toEqual(["/b.png"]);
    });

    it("draws the badge over an icon that appears after the badge", async () => {
      provider.setTabBadge(1);
      await flush();
      expect(badgeSource()).toBeUndefined();

      provider.renderHead(document, {
        link: [{ rel: "icon", href: "/late.png" }],
      });
      await flush();

      expect(badgeSource()).toBe("/late.png");
      expect(icons()).toEqual([expect.objectContaining({ badge: true })]);
    });

    it("restores an unmanaged server-rendered icon as unmanaged", async () => {
      addIcon({ rel: "icon", href: "/favicon.ico", type: "image/x-icon" });
      provider.setTabBadge(1);
      await flush();

      provider.renderHead(document, { title: "x" }, { reconcile: true });
      provider.setTabBadge(0);

      expect(icons()).toEqual([
        { href: "/favicon.ico", badge: false, managed: false, media: null },
      ]);
      expect(
        document.head.querySelector("link[rel=icon]")?.getAttribute("type"),
      ).toBe("image/x-icon");
    });

    it("leaves the icons alone when the image fails to load", async () => {
      imageFails = true;
      addIcon({ rel: "icon", href: "/favicon.png" });
      document.title = "T";

      provider.setTabBadge(4);
      await flush();

      expect(document.title).toBe("(4) T");
      expect(icons().map((it) => it.href)).toEqual(["/favicon.png"]);
    });

    it("leaves the icons alone without a canvas", async () => {
      stub(HTMLCanvasElement.prototype, "getContext", () => null);
      addIcon({ rel: "icon", href: "/favicon.png" });

      provider.setTabBadge(4);
      await flush();

      expect(icons().map((it) => it.href)).toEqual(["/favicon.png"]);
    });

    it("draws nothing over the favicon in mode none", async () => {
      addIcon({ rel: "icon", href: "/favicon.png" });
      provider.setTabBadge({ count: 4, faviconMode: "none" });
      await flush();
      expect(icons().map((it) => it.badge)).toEqual([false]);
    });
  });

  describe("owners", () => {
    it("shows the latest owner and hands back to the previous one", () => {
      document.title = "T";
      const a = Symbol("a");
      const b = Symbol("b");

      provider.setTabBadge(1, a);
      provider.setTabBadge(2, b);
      expect(document.title).toBe("(2) T");

      provider.setTabBadge(3, a);
      expect(document.title).toBe("(2) T");

      provider.clearTabBadge(b);
      expect(document.title).toBe("(3) T");

      provider.clearTabBadge(a);
      expect(document.title).toBe("T");
    });

    it("registers nothing for enabled: false", () => {
      document.title = "T";
      const Root = (props: { count: number }) => {
        useTabBadge(props.count);
        return null;
      };
      const Button = (props: TabBadgeOptions) => {
        useTabBadge(9, props);
        return null;
      };
      const { rerender } = renderWith(
        <>
          <Root count={2} />
          <Button enabled={false} />
        </>,
      );
      expect(document.title).toBe("(2) T");

      rerender(
        <AlephaContext.Provider value={alepha}>
          <Root count={2} />
          <Button enabled />
        </AlephaContext.Provider>,
      );
      expect(document.title).toBe("(9) T");

      rerender(
        <AlephaContext.Provider value={alepha}>
          <Root count={2} />
          <Button enabled={false} />
        </AlephaContext.Provider>,
      );
      expect(document.title).toBe("(2) T");
    });

    it("clears its owner on unmount", () => {
      document.title = "T";
      const Badge = () => {
        useTabBadge(4);
        return null;
      };
      const { unmount } = renderWith(<Badge />);
      expect(document.title).toBe("(4) T");
      unmount();
      expect(document.title).toBe("T");
    });
  });

  describe("lifecycle", () => {
    it("does nothing in a started container without the provider", async () => {
      const locked = Alepha.create();
      await locked.start();
      document.title = "T";
      const Badge = () => {
        useTabBadge(4);
        return null;
      };

      expect(() =>
        render(
          <AlephaContext.Provider value={locked}>
            <Badge />
          </AlephaContext.Provider>,
        ),
      ).not.toThrow();
      expect(document.title).toBe("T");
      await locked.stop();
    });

    it("clears the badge on stop", async () => {
      stubCanvas();
      stubImage();
      stubMatchMedia();
      addIcon({ rel: "icon", href: "/favicon.png" });
      document.title = "T";
      await alepha.start();

      provider.setTabBadge(2);
      await flush();
      expect(schemeListeners).toHaveLength(1);

      await alepha.stop();
      expect(document.title).toBe("T");
      expect(icons().map((it) => it.href)).toEqual(["/favicon.png"]);
      expect(schemeListeners).toHaveLength(0);
    });

    it("is a no-op outside the browser", () => {
      Object.defineProperty(alepha, "isBrowser", { value: () => false });
      document.title = "T";
      provider.setTabBadge(3);
      expect(document.title).toBe("T");
    });
  });

  const renderWith = (element: ReactNode) =>
    render(
      <AlephaContext.Provider value={alepha}>{element}</AlephaContext.Provider>,
    );
});
