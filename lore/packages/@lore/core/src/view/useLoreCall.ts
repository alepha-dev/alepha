import type { McpToolCallResult } from "alepha/mcp";
import { useMcpApp } from "alepha/mcp/view";
import { useCallback, useRef } from "react";

import { resultSentence } from "./resultSentence.ts";

/**
 * Calls one of Lore's tools and answers what it returned. Rejects with
 * Lore's own sentence when it refused or failed, which nothing tells apart,
 * or with a sentence saying Lore was not reached.
 */
export type LoreCall = <T>(
  tool: string,
  args?: Record<string, unknown>,
) => Promise<T>;

/**
 * The tools of Lore, for a view: {@link LoreCall}, the same function on each
 * render.
 */
export const useLoreCall = (): LoreCall => {
  const app = useRef(useMcpApp());
  return useCallback(
    async <T>(tool: string, args?: Record<string, unknown>): Promise<T> => {
      let result: McpToolCallResult | undefined;
      try {
        result = await app.current.callTool(tool, args);
      } catch {
        result = undefined;
      }
      if (!result || result.isError) {
        // alepha-allow no-bare-error: AlephaError would bring the core, and Zod with it, into every view
        throw new Error(resultSentence(result) ?? "Lore was not reached.");
      }
      return result.structuredContent as T;
    },
    [],
  );
};
