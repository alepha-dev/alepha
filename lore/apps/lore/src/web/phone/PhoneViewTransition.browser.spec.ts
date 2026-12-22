import { Alepha } from "alepha";
import type {
  PageViewTransitionDirection,
  ReactRouterState,
} from "alepha/react/router";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { PhoneViewTransition } from "./PhoneViewTransition.ts";

const page = (
  pathname: string,
  params: Record<string, string> = {},
): ReactRouterState =>
  ({
    url: new URL(`http://localhost/acme${pathname}`),
    params: { projectSlug: "acme", ...params },
  }) as unknown as ReactRouterState;

const quests = page("/quests");
const quest = page("/quests/12", { shortId: "12" });
const graph = page("/quests/12/graph", { shortId: "12" });
const room = page("/chat/general", { room: "general" });

describe("PhoneViewTransition", () => {
  const matchMedia = window.matchMedia;
  let phone = true;
  let reduced = false;
  let alepha: Alepha | undefined;

  beforeEach(() => {
    phone = true;
    reduced = false;
    window.matchMedia = ((query: string) => ({
      matches: query.includes("reduced-motion") ? reduced : phone,
    })) as never;
  });

  afterEach(async () => {
    window.matchMedia = matchMedia;
    document.body.replaceChildren();
    delete document.documentElement.dataset.phoneMove;
    await alepha?.stop();
    alepha = undefined;
  });

  const move = (
    from: ReactRouterState | undefined,
    target: ReactRouterState,
    direction: PageViewTransitionDirection = "push",
    browserAnimated = false,
  ) => {
    alepha ??= Alepha.create();
    const transition = alepha.inject(PhoneViewTransition);
    transition.from = from;
    transition.direction = direction;
    transition.browserAnimated = browserAnimated;
    const classes = transition.resolve(undefined, target);
    const marked = document.documentElement.dataset.phoneMove;
    // React is told to animate exactly when the stylesheet is told how.
    expect(classes).toEqual(
      marked ? { enter: "phone-move", exit: "phone-move" } : {},
    );
    return marked;
  };

  it("slides in what is opened, and out what is left", () => {
    expect(move(quests, quest)).toBe("push");
    expect(move(quest, quests, "back")).toBe("pop");
    expect(move(quests, quest, "forward")).toBe("push");
  });

  it("slides one item over another", () => {
    expect(move(quest, room)).toBe("push");
    expect(move(room, quest, "back")).toBe("pop");
  });

  it("goes out through a page's own way back", () => {
    expect(move(quest, quests)).toBe("pop");
  });

  it("does not move between the places of the tab bar and the menu", () => {
    expect(move(quests, page("/chat"))).toBeUndefined();
    expect(move(page("/chat"), quests, "back")).toBeUndefined();
    expect(move(quest, page("/chat"))).toBeUndefined();
    expect(move(quest, page(""))).toBeUndefined();
  });

  it("does not move inside the item, nor on a filter or a redirect", () => {
    expect(move(quest, graph)).toBeUndefined();
    expect(move(quests, quests)).toBeUndefined();
    expect(move(quests, quest, "replace")).toBeUndefined();
  });

  it("does not move into, out of or between projects", () => {
    const home = {
      url: new URL("http://localhost/"),
      params: {},
    } as unknown as ReactRouterState;
    const other = page("/quests/3", { projectSlug: "other", shortId: "3" });
    expect(move(undefined, quest)).toBeUndefined();
    expect(move(home, quest)).toBeUndefined();
    expect(move(quest, home, "back")).toBeUndefined();
    expect(move(quests, other)).toBeUndefined();
  });

  it("leaves a wide screen, less motion and iOS's own swipe alone", () => {
    phone = false;
    expect(move(quests, quest)).toBeUndefined();
    phone = true;
    reduced = true;
    expect(move(quests, quest)).toBeUndefined();
    reduced = false;
    expect(move(quest, quests, "back", true)).toBeUndefined();
  });

  it("waits for the menu to be closed", () => {
    const menu = document.createElement("div");
    menu.dataset.slot = "sidebar";
    menu.dataset.mobile = "true";
    document.body.append(menu);
    expect(move(quests, quest)).toBeUndefined();
  });

  it("forgets the last slide when the next page does not slide", () => {
    expect(move(quests, quest)).toBe("push");
    expect(move(quest, page("/chat"))).toBeUndefined();
  });

  it("still answers what a page asks for", () => {
    alepha = Alepha.create();
    const transition = alepha.inject(PhoneViewTransition);
    transition.from = quests;
    expect(transition.resolve({ enter: "open" }, page("/chat"))).toEqual({
      enter: "open",
    });
  });
});
