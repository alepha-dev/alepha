import { $hook } from "alepha";

/**
 * The least a page grows by when a keyboard leaves, in CSS pixels: a bar of
 * suggestions or a browser's toolbar is less.
 */
const KEYBOARD_MIN_HEIGHT = 150;

/**
 * How long the height holds still before it is read. An Android keyboard
 * coming up counts twice for an instant: the page and the view both shrink by
 * it, then the view grows back.
 */
const KEYBOARD_SETTLE_MS = 200;

/**
 * Android's back button hides the keyboard and leaves the focus in the
 * field. Nobody is typing any more: the focus goes with the keyboard, and
 * the tab bar comes back (#Q5948).
 *
 * Only under a finger: a desktop window made taller is not a keyboard
 * leaving.
 */
export class PhoneKeyboard {
  protected clear?: () => void;

  protected readonly onConfigure = $hook({
    on: "configure",
    handler: () => {
      const view = globalThis.window?.visualViewport;
      if (view && window.matchMedia("(pointer: coarse)").matches) {
        this.leaveField(view);
      }
    },
  });

  protected readonly onStop = $hook({
    on: "stop",
    handler: () => this.clear?.(),
  });

  protected leaveField(view: VisualViewport): void {
    let { width, height } = view;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settle = () => {
      const grown = view.height - height;
      const field = document.activeElement;
      if (
        view.width === width &&
        grown > KEYBOARD_MIN_HEIGHT &&
        field instanceof HTMLElement &&
        field.matches("input, textarea, [contenteditable]")
      ) {
        field.blur();
      }
      ({ width, height } = view);
    };
    const onResize = () => {
      clearTimeout(timer);
      timer = setTimeout(settle, KEYBOARD_SETTLE_MS);
    };
    view.addEventListener("resize", onResize);
    this.clear = () => {
      clearTimeout(timer);
      view.removeEventListener("resize", onResize);
    };
  }
}
