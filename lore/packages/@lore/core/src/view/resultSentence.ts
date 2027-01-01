import type { McpToolCallResult } from "alepha/mcp";

/**
 * What a tool's result says in words: Lore's own sentence, when it refused.
 */
export const resultSentence = (
  result: McpToolCallResult | undefined,
): string | undefined => {
  const words = (result?.content ?? [])
    .flatMap((it) => (it.type === "text" ? [it.text] : []))
    .join("\n")
    .trim();
  return words || undefined;
};
