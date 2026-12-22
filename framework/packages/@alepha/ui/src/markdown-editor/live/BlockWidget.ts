import { WidgetType } from "@codemirror/view";

import type { LiveBlockStore } from "./LiveBlockStore.ts";

/**
 * The place a table, a diagram or an embed takes in the text. The content is
 * React's, through {@link LiveBlockStore}.
 */
export class BlockWidget extends WidgetType {
  readonly source: string;
  readonly store: LiveBlockStore;

  constructor(source: string, store: LiveBlockStore) {
    super();
    this.source = source;
    this.store = store;
  }

  eq(other: BlockWidget): boolean {
    return other.source === this.source;
  }

  get estimatedHeight(): number {
    return Math.max(2, this.source.split("\n").length) * 32;
  }

  toDOM(): HTMLElement {
    const element = document.createElement("div");
    element.className = "alepha-live-block";
    this.store.set(element, this.source);
    return element;
  }

  /**
   * Keeps the element when only the source changed, so the block is redrawn
   * in place and never blinks.
   */
  updateDOM(element: HTMLElement): boolean {
    if (!element.classList.contains("alepha-live-block")) return false;
    this.store.set(element, this.source);
    return true;
  }

  destroy(element: HTMLElement): void {
    this.store.delete(element);
  }

  ignoreEvent(): boolean {
    return false;
  }
}
