import type { HighlightToken } from "@alepha/ui/markdown";

export interface CodeTokensProps {
  tokens: HighlightToken[];
}

/**
 * One line's highlighted tokens.
 */
const CodeTokens = (props: CodeTokensProps) =>
  props.tokens.map((token, at) =>
    token.className ? (
      <span key={at} className={token.className}>
        {token.value}
      </span>
    ) : (
      token.value
    ),
  );

export default CodeTokens;
