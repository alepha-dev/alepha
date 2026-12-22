/**
 * Back to the top of the page on screen.
 */
export class PhoneScroll {
  /**
   * The window does not scroll in a project: its page does, or one list
   * inside it. A small scroller, such as a code block, is left where it is.
   */
  public toTop(): void {
    const page = document.querySelector<HTMLElement>("main.lore-page-dots");
    if (!page) {
      return;
    }
    const behavior = window.matchMedia("(prefers-reduced-motion: reduce)")
      .matches
      ? "auto"
      : "smooth";
    for (const element of [page, ...page.querySelectorAll<HTMLElement>("*")]) {
      if (
        element.scrollTop > 0 &&
        element.clientHeight >= page.clientHeight / 2
      ) {
        element.scrollTo({ top: 0, behavior });
      }
    }
  }
}
