/**
 * The reason of a hold, written in Markdown, as the plain text its tooltip
 * shows (#Q6517). Not `descriptionSnippet`, which keeps one line of prose for
 * a row: a reason keeps its lines, its headings and its list marks, and what
 * only looks like Markdown: a handle's underscores, a product, a glob, and
 * all that a code span holds.
 */
export const holdReasonText = (markdown: string): string =>
  markdown
    .split("\n")
    .map((line) => line.trim())
    .filter(
      (line) => line && !/^((```|~~~)[\w-]*|([-*_])(\s*\3){2,})$/.test(line),
    )
    .map((line) =>
      line
        .replace(/^(>\s*)+/, "")
        // Not `#Q12`, a reference.
        .replace(/^#{1,6}\s+/, "")
        .replace(/^[*+]\s+/, "- ")
        // Text and code spans in turn: the odd parts are code.
        .split(/`+([^`]+)`+/)
        .map((part, index) => (index % 2 ? part : withoutMarks(part)))
        .join(""),
    )
    .join("\n");

const withoutMarks = (text: string): string =>
  text
    .replace(/!?\[([^[\]]*)\]\((?:[^()]|\([^()]*\))*\)/g, "$1")
    .replace(/\[\[(?:[^[\]|]*\|)?([^[\]|]*)\]\]/g, "$1")
    .replace(/<(https?:\/\/[^\s>]+)>/g, "$1")
    .replace(/(?<![\w/*])(\*{1,3})([^\s*/](?:[^*]*[^\s*])?)\1(?![\w/*])/g, "$2")
    .replace(/~~(\S(?:.*?\S)?)~~/g, "$1")
    .replace(/(?<!\w)(_{1,3})(\S(?:.*?\S)?)\1(?!\w|\.\w)/g, "$2");
