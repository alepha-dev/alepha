import { WidgetType } from "@codemirror/view";

import { markdownLinkClassName } from "../../markdown/markdownLinkClassName.ts";
import type { ResolvedLink } from "./resolvedLink.ts";

/**
 * A reference token drawn as what it names: a link, or an image.
 */
export class LinkWidget extends WidgetType {
  readonly link: ResolvedLink;

  constructor(link: ResolvedLink) {
    super();
    this.link = link;
  }

  eq(other: LinkWidget): boolean {
    return (
      other.link.image === this.link.image &&
      other.link.label === this.link.label &&
      other.link.href === this.link.href
    );
  }

  toDOM(): HTMLElement {
    if (this.link.image) {
      const image = document.createElement("img");
      image.src = this.link.href;
      image.alt = this.link.label;
      image.className = "alepha-live-image";
      return image;
    }
    const anchor = document.createElement("a");
    anchor.setAttribute("href", this.link.href);
    anchor.textContent = this.link.label;
    anchor.className = markdownLinkClassName;
    return anchor;
  }

  ignoreEvent(): boolean {
    return false;
  }
}
