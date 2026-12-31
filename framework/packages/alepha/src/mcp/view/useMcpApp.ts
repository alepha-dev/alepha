import type { McpToolCallResult } from "alepha/mcp";
import { useSyncExternalStore } from "react";

import type { McpAppBridge, McpAppState } from "./McpAppBridge.ts";
import { McpView } from "./McpView.ts";

/**
 * The MCP Apps call this view shows: the tool's input and result as the host
 * sends them, its theme, and the requests a view may make back.
 *
 * ```tsx
 * const SalesChart = () => {
 *   const app = useMcpApp();
 *   const sales = app.result?.structuredContent as
 *     | { total: number }
 *     | undefined;
 *   return (
 *     <button onClick={() => app.callTool("refresh_sales")}>
 *       {sales?.total ?? "Loading"}
 *     </button>
 *   );
 * };
 * export default SalesChart;
 * ```
 *
 * `input` holds the complete arguments only. While the model is still writing
 * them, a host may send them as `partialInput`, to preview and not to act on.
 *
 * `openLink` and `sendMessage` resolve to `false` when the host refused, for
 * instance because the person declined its confirmation:
 *
 * ```tsx
 * if (!(await app.sendMessage("Compare with last year"))) {
 *   setNotice("The message was not sent.");
 * }
 * ```
 *
 * Only inside a view mounted by `McpView.mount`, which `alepha build` and
 * `alepha dev` do for a `$tool({ ui: { view } })`, or under an explicit
 * `bridge`.
 */
export const useMcpApp = (bridge?: McpAppBridge): UseMcpAppReturn => {
  const active = bridge ?? McpView.bridge;
  if (!active) {
    // alepha-allow no-bare-error: AlephaError would bundle the core, and Zod with it, into every view
    throw new Error("useMcpApp() is used outside an MCP Apps view");
  }
  const state = useSyncExternalStore(
    (listener) => active.subscribe(listener),
    () => active.getState(),
    () => active.getState(),
  );
  return {
    ...state,
    callTool: (name, args) => active.callTool(name, args),
    openLink: (url) => active.openLink(url),
    sendMessage: (text) => active.sendMessage(text),
  };
};

export interface UseMcpAppReturn extends McpAppState {
  callTool: (
    name: string,
    args?: Record<string, unknown>,
  ) => Promise<McpToolCallResult>;
  /**
   * Ask the host to open a URL: `false` when it refused.
   */
  openLink: (url: string) => Promise<boolean>;
  /**
   * Add a message to the conversation, as the user: `false` when the host
   * refused.
   */
  sendMessage: (text: string) => Promise<boolean>;
}
