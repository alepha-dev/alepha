import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { PhoneScroll } from "./PhoneScroll.ts";

describe("PhoneScroll", () => {
  beforeAll(() => setupJsdomMocks());
  afterEach(() => document.body.replaceChildren());

  // jsdom lays nothing out.
  const box = (tag: string, height: number, top: number) => {
    const element = document.createElement(tag);
    Object.defineProperty(element, "clientHeight", { value: height });
    element.scrollTop = top;
    element.scrollTo = ((options: ScrollToOptions) => {
      element.scrollTop = options.top ?? 0;
    }) as typeof element.scrollTo;
    return element;
  };

  it("takes the page's list to the top, and leaves a code block", () => {
    const page = box("main", 800, 0);
    page.className = "lore-page-dots";
    const list = box("div", 700, 1200);
    const code = box("pre", 120, 40);
    list.append(code);
    page.append(list);
    document.body.append(page);

    new PhoneScroll().toTop();

    expect(list.scrollTop).toBe(0);
    expect(code.scrollTop).toBe(40);
  });

  it("takes the page itself to the top", () => {
    const page = box("main", 800, 500);
    page.className = "lore-page-dots";
    document.body.append(page);

    new PhoneScroll().toTop();

    expect(page.scrollTop).toBe(0);
  });

  it("does nothing outside a project", () => {
    expect(() => new PhoneScroll().toTop()).not.toThrow();
  });
});
