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
 * The page is as tall as what the phone's keyboard leaves of the screen
 * (#Q5948), so the WebView has no reason to push the header under the clock
 * to show a field, and a composer at the bottom sits on the keyboard.
 *
 * `native.css` reads `--native-height`.
 */
export class NativeKeyboard {
  protected clear: Array<() => void> = [];

  protected readonly onConfigure = $hook({
    on: "configure",
    handler: () => {
      this.followHeight();
      this.keepFocus();
      this.leaveField();
    },
  });

  protected readonly onStop = $hook({
    on: "stop",
    handler: () => {
      for (const clear of this.clear.splice(0)) {
        clear();
      }
    },
  });

  protected followHeight(): void {
    const view = window.visualViewport;
    if (!view) {
      return;
    }
    const fit = () => {
      document.documentElement.style.setProperty(
        "--native-height",
        `${view.height}px`,
      );
      if (view.offsetTop > 0) {
        window.scrollTo(0, 0);
      }
    };
    view.addEventListener("resize", fit);
    view.addEventListener("scroll", fit);
    this.clear.push(() => {
      view.removeEventListener("resize", fit);
      view.removeEventListener("scroll", fit);
    });
    fit();
  }

  /**
   * Android's back button hides the keyboard and leaves the focus in the
   * field. Nobody is typing any more: the focus goes with the keyboard, and
   * the tab bar comes back.
   */
  protected leaveField(): void {
    const view = window.visualViewport;
    if (!view) {
      return;
    }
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
    this.clear.push(() => {
      clearTimeout(timer);
      view.removeEventListener("resize", onResize);
    });
  }

  /**
   * A button of the form being typed in (Send, attach) leaves the focus in
   * the field: taking it closes the keyboard, which moves the button from
   * under the finger and swallows the tap.
   */
  protected keepFocus(): void {
    const onMouseDown = (event: MouseEvent) => {
      const typing = document.activeElement;
      const target = event.target instanceof Element ? event.target : null;
      if (
        typing?.matches("input, textarea, [contenteditable]") &&
        target?.closest("button") &&
        target.closest("form")?.contains(typing)
      ) {
        event.preventDefault();
      }
    };
    document.addEventListener("mousedown", onMouseDown, true);
    this.clear.push(() =>
      document.removeEventListener("mousedown", onMouseDown, true),
    );
  }
}
