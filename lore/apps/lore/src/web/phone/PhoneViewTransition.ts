import { $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import {
  type PageViewTransition,
  type ReactRouterState,
  ReactViewTransition,
  type ViewTransitionClasses,
} from "alepha/react/router";

/**
 * How a page takes the place of another on a phone.
 *
 * - `push`: something was opened, and comes in from the right;
 * - `pop`: it is left, and goes back out to the right.
 */
export type PhoneMove = "push" | "pop";

/**
 * How long `<html data-phone-move>` outlives the commit: the slide of
 * `phone.css`, and a margin for the browser to start it.
 */
const MOVE_MS = 700;

/**
 * Pages slide on a phone (#Q6171): what is opened comes in, what is left goes
 * out, and the places of the tab bar and the menu replace each other with no
 * movement, as in any app.
 *
 * An opened page is one whose URL names something beside the project: a quest,
 * a room, a machine. Its own tabs name the same thing, so they do not slide.
 *
 * What slides is the page's frame, not the page: a list taller than the screen
 * would be drawn whole, over the header and the tab bar. `phone.css` names the
 * frame while `<html data-phone-move>` is there; the classes answered here only
 * make React start the view transition.
 */
export class PhoneViewTransition extends ReactViewTransition {
  protected readonly dateTime = $inject(DateTimeProvider);
  protected clearing?: { clear: () => void };

  public override resolve(
    option: PageViewTransition | undefined,
    target: ReactRouterState,
  ): ViewTransitionClasses {
    const move = this.slides() ? this.moveTo(target) : undefined;
    this.mark(move);
    if (!move) {
      return super.resolve(option, target);
    }
    return { enter: "phone-move", exit: "phone-move" };
  }

  /**
   * The slide this navigation asks for, if any.
   */
  protected moveTo(target: ReactRouterState): PhoneMove | undefined {
    const from = this.from;
    if (
      !from ||
      !target.params.projectSlug ||
      from.params.projectSlug !== target.params.projectSlug
    ) {
      return undefined;
    }

    const left = this.named(from);
    const opened = this.named(target);
    if (left === opened) {
      return undefined;
    }

    if (this.direction === "back") {
      return left ? "pop" : undefined;
    }

    // A page's own way back pushes the page above it.
    if (
      left &&
      from.url.pathname.startsWith(
        `${target.url.pathname.replace(/\/$/, "")}/`,
      ) &&
      // The project's own page is above all of them, and is a place of its own.
      target.url.pathname !== `/${target.params.projectSlug}`
    ) {
      return "pop";
    }

    return opened && this.direction !== "replace" ? "push" : undefined;
  }

  /**
   * What a page's URL names beside its project, empty for a list or a board.
   */
  protected named(state: ReactRouterState): string {
    return Object.entries(state.params)
      .filter(([name, value]) => name !== "projectSlug" && value != null)
      .map(([name, value]) => `${name}=${String(value)}`)
      .sort()
      .join("&");
  }

  protected slides(): boolean {
    return (
      typeof window !== "undefined" &&
      !this.browserAnimated &&
      !this.prefersReducedMotion &&
      window.matchMedia?.("(max-width: 767px)").matches === true &&
      // The menu's sheet is closing over the page: one movement at a time.
      !document.querySelector('[data-slot="sidebar"][data-mobile="true"]')
    );
  }

  protected mark(move: PhoneMove | undefined): void {
    if (typeof document === "undefined") {
      return;
    }
    this.clearing?.clear();
    this.clearing = undefined;
    const root = document.documentElement;
    if (!move) {
      delete root.dataset.phoneMove;
      return;
    }
    root.dataset.phoneMove = move;
    this.clearing = this.dateTime.createTimeout(() => {
      delete root.dataset.phoneMove;
    }, MOVE_MS);
  }
}
