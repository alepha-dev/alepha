/**
 * What the views Lore shows inside an MCP host are made of (#E275): a read
 * that keeps itself fresh, what stands on screen around it, the link to
 * Lore, a button that asks first and the clock.
 *
 * A view is one HTML document sent whole on each read, in a sandboxed frame
 * with no router, no container and no translations. So what a file of
 * `src/view` imports at run time is a closed list
 * (`scripts/conventions/lore-package-graph.ts`), and a tool reaches its view
 * through `ui: { view: () => import(...) }` only.
 *
 * @module
 */

export { AskFirstButton, type AskFirstButtonProps } from "./AskFirstButton.tsx";
export { isWebAddress } from "./isWebAddress.ts";
export { type LoreReadPace, type LoreReadState } from "./LoreReadLoop.ts";
export { LoreView, type LoreViewProps } from "./LoreView.tsx";
export { OpenInLore, type OpenInLoreProps } from "./OpenInLore.tsx";
export { type LoreCall, useLoreCall } from "./useLoreCall.ts";
export {
  type LoreRead,
  type UseLoreReadOptions,
  useLoreRead,
} from "./useLoreRead.ts";
export { useOpenLink, type UseOpenLinkReturn } from "./useOpenLink.ts";
export { useViewNow } from "./useViewNow.ts";
export { viewNow } from "./viewNow.ts";
