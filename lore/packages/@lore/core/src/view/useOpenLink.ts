import { useMcpApp } from "alepha/mcp/view";
import { useState } from "react";

export interface UseOpenLinkReturn {
  /**
   * Ask the host to open an address.
   */
  open: (url: string) => Promise<void>;
  /**
   * The address the host did not open, to show as text so the person can
   * still take it.
   */
  refused?: string;
}

/**
 * Opens a link from a view. The frame is sandboxed: a plain `<a>` does
 * nothing, or replaces the view.
 */
export const useOpenLink = (): UseOpenLinkReturn => {
  const app = useMcpApp();
  const [refused, setRefused] = useState<string>();
  return {
    open: async (url) => {
      const opened = await app.openLink(url).catch(() => false);
      setRefused(opened ? undefined : url);
    },
    ...(refused === undefined ? {} : { refused }),
  };
};
