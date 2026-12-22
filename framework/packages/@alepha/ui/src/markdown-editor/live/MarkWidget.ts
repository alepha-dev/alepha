import { WidgetType } from "@codemirror/view";

/**
 * A piece of syntax drawn as what it means: a list's bullet, or a divider.
 */
export class MarkWidget extends WidgetType {
  readonly mark: "bullet" | "divider";

  constructor(mark: "bullet" | "divider") {
    super();
    this.mark = mark;
  }

  eq(other: MarkWidget): boolean {
    return other.mark === this.mark;
  }

  toDOM(): HTMLElement {
    const element = document.createElement("span");
    element.className = `alepha-live-${this.mark}`;
    if (this.mark === "bullet") element.textContent = "•";
    return element;
  }

  ignoreEvent(): boolean {
    return false;
  }
}
