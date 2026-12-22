import { Alepha } from "alepha";
import { beforeEach, describe, it } from "vitest";

import { NativeSwipeBack } from "../index.ts";

/**
 * jsdom has no shell: what the plugin is told is recorded.
 */
class RecordedSwipeBack extends NativeSwipeBack {
  public readonly calls: boolean[] = [];
  public shell = true;

  protected override available(): boolean {
    return this.shell;
  }

  protected override async set(enabled: boolean): Promise<void> {
    this.calls.push(enabled);
  }
}

const boot = async (shell = true) => {
  const alepha = Alepha.create();
  const swipe = alepha.inject(RecordedSwipeBack);
  swipe.shell = shell;
  await alepha.start();
  return { alepha, swipe };
};

const open = (role: string) => {
  const element = document.createElement("div");
  element.setAttribute("role", role);
  document.body.append(element);
  return element;
};

const settle = () => new Promise<void>((resolve) => queueMicrotask(resolve));

describe("NativeSwipeBack", () => {
  beforeEach(() => {
    document.body.innerHTML = '<div id="root"></div>';
  });

  it("pauses the swipe while a dialog is open", async ({ expect }) => {
    const { alepha, swipe } = await boot();
    expect(swipe.calls).toEqual([]);

    const dialog = open("dialog");
    await settle();
    expect(swipe.calls).toEqual([false]);

    // On its way out: still in the page, no longer in the way.
    dialog.setAttribute("data-closed", "");
    await settle();
    expect(swipe.calls).toEqual([false, true]);

    dialog.remove();
    await settle();
    expect(swipe.calls).toEqual([false, true]);
    await alepha.stop();
  });

  it("stays paused until the last one closes", async ({ expect }) => {
    const { alepha, swipe } = await boot();

    const sheet = open("dialog");
    const menu = open("menu");
    await settle();
    menu.remove();
    await settle();
    expect(swipe.calls).toEqual([false]);

    sheet.remove();
    await settle();
    expect(swipe.calls).toEqual([false, true]);
    await alepha.stop();
  });

  it("asks nothing of a shell without the plugin", async ({ expect }) => {
    const { alepha, swipe } = await boot(false);

    open("dialog");
    await settle();

    expect(swipe.calls).toEqual([]);
    await alepha.stop();
  });
});
