import { Alepha } from "alepha";
import { BrowserHeadProvider } from "alepha/react/head";
import { afterEach, describe, expect, it } from "vitest";

import { sigilPageTitle } from "../sigilPageTitle.ts";

/**
 * A feedback report carries the page's own title, not the tab badge's
 * `(3) ` prefix an unread count puts in front of it.
 */
describe("sigilPageTitle", () => {
  afterEach(() => {
    document.title = "";
  });

  it("reads the unbadged title while a tab badge shows", () => {
    const alepha = Alepha.create();
    const head = alepha.inject(BrowserHeadProvider);
    document.title = "Quests";
    head.setTabBadge(3);
    expect(document.title).toBe("(3) Quests");

    expect(sigilPageTitle(alepha)()).toBe("Quests");
  });

  it("reads document.title in an app without the head provider", () => {
    const alepha = Alepha.create();
    document.title = "Plain page";

    expect(sigilPageTitle(alepha)()).toBe("Plain page");
  });
});
