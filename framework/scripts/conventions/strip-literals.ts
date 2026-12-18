/**
 * Blank out comments and string bodies, keeping every newline, so a line
 * scan sees only real code.
 */
export const stripLiterals = (src: string): string => {
  let out = "";
  let i = 0;
  const keep = (ch: string): string => (ch === "\n" ? "\n" : " ");

  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1];

    if (ch === "/" && next === "/") {
      while (i < src.length && src[i] !== "\n") out += keep(src[i++]);
      continue;
    }
    if (ch === "/" && next === "*") {
      const end = src.indexOf("*/", i + 2);
      const stop = end === -1 ? src.length : end + 2;
      while (i < stop) out += keep(src[i++]);
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      const quote = ch;
      out += ch;
      i++;
      while (i < src.length) {
        if (src[i] === "\\") {
          out += "  ".slice(0, 2 - (src[i + 1] === "\n" ? 1 : 0));
          if (src[i + 1] === "\n") out += "\n";
          i += 2;
          continue;
        }
        if (src[i] === quote) break;
        out += keep(src[i++]);
      }
      out += src[i] ?? "";
      i++;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
};
