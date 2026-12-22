/**
 * The longest open link held back: past it, a `[` is taken for a plain
 * bracket.
 */
const OPEN_LINK_MAX = 200;

/**
 * Markdown cut in the middle, made to read as it will once the rest is
 * there: a bold or a code span the cut left open is closed, and a link still
 * being written waits, instead of its raw marks showing for a moment.
 *
 * Only the last line is looked at, since these marks end with their line,
 * and nothing is touched inside a fenced block.
 */
export const closeStreamedMarkdown = (cut: string): string => {
  const fences = cut.match(/^\s*(?:```|~~~)/gm)?.length ?? 0;
  if (fences % 2 === 1) return cut;

  const start = cut.lastIndexOf("\n") + 1;
  const before = cut.slice(0, start);
  let line = cut.slice(start);

  // Code first: a mark inside it is text.
  if ((line.match(/`/g)?.length ?? 0) % 2 === 1) {
    return before + (line.endsWith("`") ? line.slice(0, -1) : `${line}\``);
  }
  const mask = (value: string) =>
    value.replace(/`[^`]*`/g, (code) => "x".repeat(code.length));

  const link = /!?\[(?:[^\]]*|[^\]]*\]\([^)]*)$/.exec(mask(line));
  if (link && line.length - link.index <= OPEN_LINK_MAX) {
    line = line.slice(0, link.index);
  }

  if ((mask(line).match(/\*\*/g)?.length ?? 0) % 2 === 1) {
    line = line.trimEnd();
    line = line.endsWith("**") ? line.slice(0, -2) : `${line}**`;
  }
  return before + line;
};
