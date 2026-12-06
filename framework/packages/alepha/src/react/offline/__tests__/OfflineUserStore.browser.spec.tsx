import { $inject, Alepha } from "alepha";
import { AlephaReact } from "alepha/react";
import { $page, Redirection, reactBootOptions } from "alepha/react/router";
import { act } from "react";
import { beforeEach, describe, it } from "vitest";

import {
  $serviceWorker,
  AlephaReactOffline,
  OfflineUserStore,
  OfflineWorker,
  offlineOptions,
} from "../index.browser.ts";

const USER = "alepha.security.user";
const LINKS = "alepha.server.request.apiLinks";
const KEY = "alepha-offline:/:user";

const alice = { id: "u1", name: "Alice" };
const links = { prefix: "/api", actions: {} };

/**
 * The document a page arrives in: a page rendered for a request (shared and
 * private state), a prerendered one (shared only), or the worker's offline
 * shell (neither, the marker on `<html>`).
 */
const page = (
  kind: "rendered" | "prerendered" | "shell",
  personal: Record<string, unknown> = {},
) => {
  document.documentElement.removeAttribute(OfflineUserStore.SHELL_MARKER);
  let html = '<div id="root"></div>';
  if (kind !== "shell") {
    html += '<script id="__ssr" type="application/json">{}</script>';
  } else {
    document.documentElement.setAttribute(OfflineUserStore.SHELL_MARKER, "");
  }
  if (kind === "rendered") {
    html += `<script id="__ssr_private" type="application/json">${JSON.stringify(personal)}</script>`;
  }
  document.body.innerHTML = html;
};

const kept = () => {
  const raw = localStorage.getItem(KEY);
  return raw ? JSON.parse(raw) : undefined;
};

class App {
  alepha = $inject(Alepha);
  offline = $serviceWorker();
  home = $page({
    path: "/",
    loader: () => {
      // A page guarded by a sign-in, its loader calling no API.
      const user = this.alepha.store.get(USER) as { name: string } | undefined;
      if (!user) {
        throw new Redirection({ redirect: "/login" });
      }
      return { name: user.name };
    },
    component: (props: { name: string }) => <p>notes of {props.name}</p>,
  });
  login = $page({ path: "/login", component: () => <p>sign in</p> });
}

/**
 * A store whose page is controlled by a worker: what it posts is recorded.
 */
class ControlledStore extends OfflineUserStore {
  public static posted: unknown[] = [];

  protected override controller() {
    return {
      postMessage: (message: unknown) => ControlledStore.posted.push(message),
    } as unknown as ServiceWorker;
  }
}

const boot = async (setup?: (alepha: Alepha) => void) => {
  const alepha = Alepha.create()
    .with({ provide: OfflineUserStore, use: ControlledStore })
    .with(AlephaReact)
    .with(AlephaReactOffline)
    .with(App);
  setup?.(alepha);
  await act(async () => {
    await alepha.start();
  });
  await act(async () => {});
  return { alepha, store: alepha.inject(OfflineUserStore) };
};

describe("OfflineUserStore", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/");
    localStorage.clear();
    ControlledStore.posted = [];
  });

  describe("on a page rendered for a request", () => {
    it("keeps the signed-in user and the API links, nothing else", async ({
      expect,
    }) => {
      page("rendered", {
        [USER]: alice,
        [LINKS]: links,
        "alepha.other.personal": "secret",
      });

      await boot();

      expect(kept()).toEqual({ [USER]: alice, [LINKS]: links });
    });

    it("forgets the kept user when nobody is signed in", async ({ expect }) => {
      localStorage.setItem(KEY, JSON.stringify({ [USER]: alice }));
      page("rendered", {});

      await boot();

      expect(kept()).toBeUndefined();
    });
  });

  it("changes nothing on a prerendered page, which says nothing of the user", async ({
    expect,
  }) => {
    localStorage.setItem(KEY, JSON.stringify({ [USER]: alice }));
    page("prerendered");

    await boot();

    expect(kept()).toEqual({ [USER]: alice });
  });

  describe("booting from the offline shell", () => {
    it("restores the user before the first transition: the guarded page renders for them", async ({
      expect,
    }) => {
      localStorage.setItem(
        KEY,
        JSON.stringify({ [USER]: alice, [LINKS]: links }),
      );
      page("shell");

      const { alepha } = await boot((it) =>
        it.store.set(reactBootOptions, { offline: true, deadline: 1000 }),
      );

      expect(document.getElementById("root")?.textContent).toBe(
        "notes of Alice",
      );
      expect(alepha.store.get(LINKS)).toEqual(links);
    });

    it("signs nobody in with no user kept", async ({ expect }) => {
      page("shell");

      await boot((it) =>
        it.store.set(reactBootOptions, { offline: true, deadline: 1000 }),
      );

      expect(document.getElementById("root")?.textContent).toBe("sign in");
    });

    it("forgets a kept user that no longer fits the atom", async ({
      expect,
    }) => {
      localStorage.setItem(KEY, JSON.stringify({ [USER]: { id: 42 } }));
      page("shell");

      await boot((it) =>
        it.store.set(reactBootOptions, { offline: true, deadline: 1000 }),
      );

      expect(document.getElementById("root")?.textContent).toBe("sign in");
      expect(kept()).toBeUndefined();
    });
  });

  it("restores nothing on a page that is not the shell", async ({ expect }) => {
    localStorage.setItem(KEY, JSON.stringify({ [USER]: alice }));
    page("prerendered");

    const { alepha } = await boot();

    expect(alepha.store.get(USER)).toBeUndefined();
  });

  it("keeps a sign-in as it happens, and forgets it on a logout", async ({
    expect,
  }) => {
    page("prerendered");
    const { alepha } = await boot();

    alepha.store.set(USER, alice);
    await act(async () => {});
    expect(kept()).toEqual({ [USER]: alice });

    await alepha.events.emit("react:auth:logout:before", {});
    expect(kept()).toBeUndefined();
  });

  describe("tells the worker to forget what it kept", () => {
    const forget = { type: OfflineWorker.MESSAGE_FORGET };

    it("on a logout", async ({ expect }) => {
      page("prerendered");
      const { alepha } = await boot();

      await alepha.events.emit("react:auth:logout:before", {});

      expect(ControlledStore.posted).toEqual([forget]);
    });

    it("when a page says nobody is signed in any more", async ({ expect }) => {
      localStorage.setItem(KEY, JSON.stringify({ [USER]: alice }));
      page("rendered", {});

      await boot();

      expect(ControlledStore.posted).toEqual([forget]);
    });

    it("when another user signs in", async ({ expect }) => {
      localStorage.setItem(KEY, JSON.stringify({ [USER]: alice }));
      page("rendered", { [USER]: { id: "u2", name: "Bob" } });

      await boot();

      expect(ControlledStore.posted).toEqual([forget]);
      expect(kept()[USER].name).toBe("Bob");
    });

    it("but not when the same user is seen again", async ({ expect }) => {
      localStorage.setItem(KEY, JSON.stringify({ [USER]: alice }));
      page("rendered", { [USER]: alice });

      await boot();

      expect(ControlledStore.posted).toEqual([]);
    });
  });

  it("keeps nothing when turned off", async ({ expect }) => {
    page("rendered", { [USER]: alice });

    await boot((it) => it.store.set(offlineOptions, { enabled: false }));

    expect(kept()).toBeUndefined();
  });
});
