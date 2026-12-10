import { afterEach, describe, expect, it } from "vitest";

import { openSigilFeedback } from "../SigilFeedbackButton.tsx";

/**
 * A host page opens the feedback form with a pre-filled text (#Q4890): it
 * rides the popup URL as `text`, beside the page context, and nothing else
 * happens until the reporter submits the form.
 */
describe("openSigilFeedback", () => {
  const originalOpen = window.open;
  afterEach(() => {
    window.open = originalOpen;
  });

  const open = (text?: string) => {
    const urls: string[] = [];
    window.open = ((url: string) => {
      urls.push(url);
      return { postMessage: () => {} } as unknown as Window;
    }) as typeof window.open;
    openSigilFeedback("https://lore.example.test/acme/request", { text });
    return new URL(urls[0]!);
  };

  it("carries the text beside the page context", () => {
    const url = open("  a selected passage  ");

    expect(url.searchParams.get("text")).toBe("a selected passage");
    expect(url.searchParams.get("path")).toBe(window.location.pathname);
  });

  it("caps the text like every other context value", () => {
    expect(open("x".repeat(5000)).searchParams.get("text")).toHaveLength(2000);
  });

  it("sends no text key without one", () => {
    expect(open().searchParams.has("text")).toBe(false);
  });
});
