import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SIGIL_FEEDBACK_SUBMITTED_MESSAGE } from "../../../shared/sigilMessages.ts";
import {
  SIGIL_FEEDBACK_DRAG_HOLD_MS,
  SigilFeedbackButton,
  type SigilFeedbackButtonProps,
} from "../SigilFeedbackButton.tsx";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const mockButtonRect = (
  button: HTMLElement,
  rect: { left: number; top: number; width: number; height: number },
) => {
  button.getBoundingClientRect = () =>
    ({
      left: rect.left,
      top: rect.top,
      right: rect.left + rect.width,
      bottom: rect.top + rect.height,
      width: rect.width,
      height: rect.height,
      x: rect.left,
      y: rect.top,
      toJSON: () => ({}),
    }) as DOMRect;
};

describe("SigilFeedbackButton long-press drag (#Q5661)", () => {
  let openCalls: string[];

  beforeEach(() => {
    openCalls = [];
    Object.defineProperty(window, "innerWidth", {
      value: 1000,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(window, "innerHeight", {
      value: 800,
      configurable: true,
      writable: true,
    });
    vi.stubGlobal("open", (url: string) => {
      openCalls.push(url);
      return {};
    });
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  const mount = (props: Partial<SigilFeedbackButtonProps> = {}) => {
    return render(
      <SigilFeedbackButton
        feedbackUrl="https://lore.alepha.app/alepha/request"
        holdDelayMs={30}
        {...props}
      />,
    );
  };

  it("defaults the hold threshold to 1500ms and keeps short clicks opening feedback", async () => {
    expect(SIGIL_FEEDBACK_DRAG_HOLD_MS).toBe(1500);
    mount({ holdDelayMs: undefined });
    const button = screen.getByLabelText("Feedback");
    mockButtonRect(button, { left: 946, top: 746, width: 38, height: 38 });

    fireEvent.pointerDown(button, {
      pointerId: 1,
      pointerType: "mouse",
      button: 0,
      isPrimary: true,
      clientX: 960,
      clientY: 760,
    });
    fireEvent.pointerUp(button, {
      pointerId: 1,
      pointerType: "mouse",
      button: 0,
      clientX: 960,
      clientY: 760,
    });
    fireEvent.click(button);

    expect(button.dataset.dragging).toBeUndefined();
    expect(button.dataset.positioned).toBeUndefined();
    expect(openCalls).toHaveLength(1);
    expect(openCalls[0]).toContain("https://lore.alepha.app/alepha/request");
  });

  it("cancels the hold when pointer moves past slop or releases early", async () => {
    mount({ holdDelayMs: 40 });
    const button = screen.getByLabelText("Feedback");
    mockButtonRect(button, { left: 946, top: 746, width: 38, height: 38 });

    // Early release cancels hold.
    fireEvent.pointerDown(button, {
      pointerId: 1,
      pointerType: "mouse",
      button: 0,
      isPrimary: true,
      clientX: 960,
      clientY: 760,
    });
    await sleep(10);
    fireEvent.pointerUp(button, {
      pointerId: 1,
      pointerType: "mouse",
      button: 0,
      clientX: 960,
      clientY: 760,
    });
    await sleep(50);
    expect(button.dataset.dragging).toBeUndefined();

    // Movement past slop threshold before hold completes cancels hold.
    fireEvent.pointerDown(button, {
      pointerId: 2,
      pointerType: "touch",
      isPrimary: true,
      clientX: 960,
      clientY: 760,
    });
    fireEvent.pointerMove(button, {
      pointerId: 2,
      pointerType: "touch",
      clientX: 975,
      clientY: 760,
    });
    await sleep(55);
    expect(button.dataset.dragging).toBeUndefined();
    expect(button.dataset.positioned).toBeUndefined();

    // Pointer leaving the button and releasing on window before hold completes
    // cancels the hold so the button never enters dragging mode later.
    fireEvent.pointerDown(button, {
      pointerId: 3,
      pointerType: "mouse",
      button: 0,
      isPrimary: true,
      clientX: 960,
      clientY: 760,
    });
    await sleep(10);
    fireEvent.pointerUp(window, {
      pointerId: 3,
      pointerType: "mouse",
      button: 0,
      clientX: 100,
      clientY: 100,
    });
    await sleep(55);
    expect(button.dataset.dragging).toBeUndefined();
    expect(button.dataset.positioned).toBeUndefined();
    fireEvent.click(button);
    expect(openCalls).toHaveLength(1);
  });

  it("enters drag mode after long-press, moves the button, clamps to viewport, and suppresses the trailing click", async () => {
    mount({ holdDelayMs: 25 });
    const button = screen.getByLabelText("Feedback");
    mockButtonRect(button, { left: 946, top: 746, width: 38, height: 38 });

    fireEvent.pointerDown(button, {
      pointerId: 3,
      pointerType: "mouse",
      button: 0,
      isPrimary: true,
      clientX: 960,
      clientY: 760,
    });

    await act(async () => {
      await sleep(40);
    });

    expect(button.dataset.dragging).toBe("true");
    expect(button.dataset.positioned).toBe("true");

    // Drag up-left to (400, 300).
    fireEvent.pointerMove(button, {
      pointerId: 3,
      pointerType: "mouse",
      buttons: 1,
      clientX: 414,
      clientY: 314,
    });
    expect(button.style.left).toBe("400px");
    expect(button.style.top).toBe("300px");

    // Drag past top-left boundary -> clamped to 8px margin.
    fireEvent.pointerMove(button, {
      pointerId: 3,
      pointerType: "mouse",
      buttons: 1,
      clientX: -500,
      clientY: -500,
    });
    expect(button.style.left).toBe("8px");
    expect(button.style.top).toBe("8px");

    // Drag past bottom-right boundary -> clamped to viewport - size - 8px.
    fireEvent.pointerMove(button, {
      pointerId: 3,
      pointerType: "mouse",
      buttons: 1,
      clientX: 3000,
      clientY: 3000,
    });
    expect(button.style.left).toBe("954px");
    expect(button.style.top).toBe("754px");

    // Release and fire synthetic trailing click -> popup must NOT open.
    fireEvent.pointerUp(button, {
      pointerId: 3,
      pointerType: "mouse",
      button: 0,
      clientX: 3000,
      clientY: 3000,
    });
    expect(button.dataset.dragging).toBeUndefined();
    fireEvent.click(button);
    expect(openCalls).toHaveLength(0);

    // Subsequent normal click opens the popup again.
    fireEvent.click(button);
    expect(openCalls).toHaveLength(1);
  });

  it("re-clamps moved position on window resize and keeps position strictly in-memory", async () => {
    const view = mount({ holdDelayMs: 25 });
    const button = screen.getByLabelText("Feedback");
    mockButtonRect(button, { left: 946, top: 746, width: 38, height: 38 });

    fireEvent.pointerDown(button, {
      pointerId: 4,
      pointerType: "touch",
      isPrimary: true,
      clientX: 960,
      clientY: 760,
    });
    await act(async () => {
      await sleep(40);
    });
    fireEvent.pointerMove(button, {
      pointerId: 4,
      pointerType: "touch",
      clientX: 860,
      clientY: 660,
    });
    fireEvent.pointerUp(button, {
      pointerId: 4,
      pointerType: "touch",
      clientX: 860,
      clientY: 660,
    });
    expect(button.style.left).toBe("846px");
    expect(button.style.top).toBe("646px");

    // Never writes to Web Storage.
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);

    // Shrink viewport and emit resize -> position clamps inside new bounds.
    Object.defineProperty(window, "innerWidth", {
      value: 500,
      configurable: true,
    });
    Object.defineProperty(window, "innerHeight", {
      value: 400,
      configurable: true,
    });
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    expect(button.style.left).toBe("454px");
    expect(button.style.top).toBe("354px");

    // Unmount and remount (simulating reload) resets to default corner.
    view.unmount();
    mount({ holdDelayMs: 25 });
    const fresh = screen.getByLabelText("Feedback");
    expect(fresh.dataset.positioned).toBeUndefined();
    expect(fresh.style.left).toBe("");
    expect(fresh.style.top).toBe("");
  });

  it("handles tab shape on left/right sides and keeps the Thank you pill inside the viewport", async () => {
    mount({
      shape: "tab",
      position: "bottom-left",
      holdDelayMs: 25,
    });
    const button = screen.getByLabelText("Feedback");
    mockButtonRect(button, { left: 0, top: 360, width: 28, height: 80 });

    const css = Array.from(document.querySelectorAll("style"))
      .map((s) => s.textContent)
      .join("");
    expect(css).toContain(
      'button.alepha-sigil-fb[data-shape="tab"][data-side="left"][data-positioned="true"]',
    );
    expect(css).toContain("transform: rotate(180deg);");
    expect(css).toContain(
      'button.alepha-sigil-fb[data-shape][data-dragging="true"]',
    );
    expect(css).toContain("cursor: grabbing;");

    // Drag near the top edge so "Thank you!" must flip below the button.
    fireEvent.pointerDown(button, {
      pointerId: 5,
      pointerType: "mouse",
      button: 0,
      isPrimary: true,
      clientX: 14,
      clientY: 400,
    });
    await act(async () => {
      await sleep(40);
    });
    fireEvent.pointerMove(button, {
      pointerId: 5,
      pointerType: "mouse",
      buttons: 1,
      clientX: 14,
      clientY: 20,
    });
    fireEvent.pointerUp(button, {
      pointerId: 5,
      pointerType: "mouse",
      button: 0,
      clientX: 14,
      clientY: 20,
    });

    expect(button.dataset.positioned).toBe("true");
    expect(button.style.top).toBe("8px");

    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: { type: SIGIL_FEEDBACK_SUBMITTED_MESSAGE },
        }),
      );
    });
    const thanks = screen.getByRole("status");
    // Placed below the button since button top (8px) < 52px threshold.
    expect(thanks.style.bottom).toBe("auto");
    expect(Number.parseInt(thanks.style.top, 10)).toBeGreaterThanOrEqual(88);
  });
});
