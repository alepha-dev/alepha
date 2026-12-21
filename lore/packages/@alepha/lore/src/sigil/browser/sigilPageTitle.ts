import type { Alepha } from "alepha";
import { BrowserHeadProvider } from "alepha/react/head";

/**
 * Read the host page's own title for a feedback report. A tab badge (an
 * unread count) prefixes `document.title` with `(3) `: the report is about
 * the page, not about how many messages waited when it was sent, so the
 * title comes from the head provider, which knows the unbadged one, when the
 * app has it.
 */
export const sigilPageTitle = (alepha: Alepha) => (): string | undefined => {
  if (!alepha.has(BrowserHeadProvider)) {
    return document.title;
  }
  return alepha.inject(BrowserHeadProvider).getHead(document).title;
};
