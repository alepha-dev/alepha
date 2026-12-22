import { highlightLanguageOf } from "@alepha/ui/markdown";

/**
 * The most lines a selection carries into a message or a quest.
 */
export const CODE_QUOTE_LINES = 60;

/**
 * Selected lines as Markdown: where they are, then the lines in a fence
 * longer than any inside them. `href` makes the place a link.
 */
export const codeQuote = (input: {
  path: string;
  text: string;
  range: [number, number];
  href?: string;
}): string => {
  const [from, to] = input.range;
  const lines = input.text.split("\n").slice(from - 1, to);
  const shown = lines.slice(0, CODE_QUOTE_LINES);
  const place = `${input.path} ${from === to ? `L${from}` : `L${from}-${to}`}`;
  const ticks = Math.max(
    3,
    ...[...shown.join("\n").matchAll(/`{3,}/g)].map((it) => it[0].length + 1),
  );
  const fence = "`".repeat(ticks);
  return [
    input.href ? `[${place}](${input.href})` : place,
    "",
    `${fence}${highlightLanguageOf(input.path) ?? ""}`,
    ...shown,
    ...(lines.length > shown.length ? ["..."] : []),
    fence,
  ].join("\n");
};
