export type CodeOutlineKind = "function" | "type" | "value" | "heading";

export interface CodeOutlineItem {
  /**
   * 1-based.
   */
  line: number;
  name: string;
  kind: CodeOutlineKind;
  depth: number;
}

const SCRIPT = /\.(?:[cm]?[jt]sx?)$/i;
const MARKDOWN = /\.(?:md|markdown|mdx)$/i;
const PYTHON = /\.pyi?$/i;
const GO = /\.go$/i;
const RUST = /\.rs$/i;

/**
 * What a file declares, line by line, for the reader to jump to: the
 * headings of a Markdown file, the top-level declarations of a source file
 * and the members of its classes. Read from how the lines are written, not
 * parsed: a language it does not know has no outline.
 */
export const codeOutline = (path: string, text: string): CodeOutlineItem[] => {
  const lines = text.split("\n");
  if (MARKDOWN.test(path)) return markdown(lines);
  const read = SCRIPT.test(path)
    ? script
    : PYTHON.test(path)
      ? python
      : GO.test(path)
        ? go
        : RUST.test(path)
          ? rust
          : undefined;
  if (!read) return [];
  return lines.flatMap((line, index) => {
    const found = read(line);
    return found ? [{ line: index + 1, ...found }] : [];
  });
};

type Found = Omit<CodeOutlineItem, "line">;

const markdown = (lines: string[]): CodeOutlineItem[] => {
  const out: CodeOutlineItem[] = [];
  let fence: string | undefined;
  lines.forEach((line, index) => {
    const mark = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (mark) {
      if (!fence) fence = mark;
      else if (mark[0] === fence[0] && mark.length >= fence.length)
        fence = undefined;
      return;
    }
    if (fence) return;
    const heading = /^(#{1,4})\s+(.+?)\s*#*$/.exec(line);
    if (heading) {
      out.push({
        line: index + 1,
        name: heading[2]!.replace(/[`*]/g, ""),
        kind: "heading",
        depth: heading[1]!.length - 1,
      });
    }
  });
  return out;
};

const script = (line: string): Found | undefined => {
  const top =
    /^(?:export )?(?:default )?(?:declare )?(?:abstract )?(?:async )?(interface|type|enum|class|const|let|function\*?) (\w[\w$]*)/.exec(
      line,
    );
  if (top) {
    const [, word, name] = top as unknown as [string, string, string];
    return {
      name,
      depth: 0,
      kind: /^(?:interface|type|enum)$/.test(word)
        ? "type"
        : /^(?:class|function)/.test(word) ||
            /=>\s*[{(]?\s*$|=\s*(?:async\s*)?\(/.test(line)
          ? "function"
          : "value",
    };
  }
  const method =
    /^ {2}(?:(?:public|protected|private|static|override|async|readonly|get|set) )*(#?\w[\w$]*)(?:<[^>]*>)?\(.*(?:\{|\()?$/.exec(
      line,
    );
  if (
    method &&
    !/^ {2}(?:if|for|while|switch|return|await|throw)\b/.test(line)
  ) {
    // A call at this depth ends with `;`: only a declaration opens a body.
    return /[;,]\s*$/.test(line)
      ? undefined
      : { name: method[1]!, kind: "function", depth: 1 };
  }
  const field =
    /^ {2}(?:(?:public|protected|private|static|readonly) )*(\w[\w$]*)\s*=\s*(\$\w+)/.exec(
      line,
    );
  if (field) return { name: field[1]!, kind: "value", depth: 1 };
  return undefined;
};

const python = (line: string): Found | undefined => {
  const match = /^( {4}|\t)?(?:async )?(def|class) (\w+)/.exec(line);
  return match
    ? {
        name: match[3]!,
        kind: match[2] === "class" ? "type" : "function",
        depth: match[1] ? 1 : 0,
      }
    : undefined;
};

const go = (line: string): Found | undefined => {
  const match = /^(func|type|const|var) (?:\([^)]*\) )?(\w+)/.exec(line);
  return match
    ? {
        name: match[2]!,
        kind:
          match[1] === "func"
            ? "function"
            : match[1] === "type"
              ? "type"
              : "value",
        depth: 0,
      }
    : undefined;
};

const rust = (line: string): Found | undefined => {
  const match =
    /^( {4})?(?:pub(?:\([^)]*\))? )?(?:async )?(fn|struct|enum|trait|type|const|static|mod) (\w+)/.exec(
      line,
    );
  return match
    ? {
        name: match[3]!,
        kind:
          match[2] === "fn"
            ? "function"
            : /^(?:const|static|mod)$/.test(match[2]!)
              ? "value"
              : "type",
        depth: match[1] ? 1 : 0,
      }
    : undefined;
};
