import { $hook } from "alepha";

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
    let height = view.height;
    const fit = () => {
      document.documentElement.style.setProperty(
        "--native-height",
        `${view.height}px`,
      );
      const pushed = view.offsetTop > 0;
      if (pushed) {
        window.scrollTo(0, 0);
      }
      if (pushed || view.height < height) {
        this.showField(view);
      }
      height = view.height;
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
   * Brings the field being typed in above the keyboard: held at the top, the
   * WebView no longer does it for a field inside a page that scrolls.
   */
  protected showField(view: VisualViewport): void {
    const field = document.activeElement;
    if (!field?.matches("input, textarea, [contenteditable]")) {
      return;
    }
    const { top, bottom } = field.getBoundingClientRect();
    if (top < 0 || bottom > view.height) {
      field.scrollIntoView({ block: "center" });
    }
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
