import type { TagStyle } from "@codemirror/language";
import { tags } from "@lezer/highlight";

/**
 * The colours of the code in a fence, from the `--hljs-*` palette
 * `MarkdownView` uses, so an edited and a rendered block look the same.
 */
export const codeHighlightSpecs: TagStyle[] = [
  { tag: [tags.keyword, tags.moduleKeyword], color: "var(--hljs-keyword)" },
  {
    tag: [tags.string, tags.special(tags.string), tags.regexp],
    color: "var(--hljs-string)",
  },
  {
    tag: [tags.number, tags.bool, tags.null, tags.literal],
    color: "var(--hljs-number)",
  },
  {
    tag: [tags.comment, tags.lineComment, tags.blockComment],
    color: "var(--hljs-comment)",
    fontStyle: "italic",
  },
  {
    tag: [tags.function(tags.variableName), tags.labelName],
    color: "var(--hljs-title)",
  },
  { tag: [tags.className, tags.namespace], color: "var(--hljs-title)" },
  { tag: tags.typeName, color: "var(--hljs-builtin)" },
  { tag: [tags.tagName, tags.attributeName], color: "var(--hljs-tag)" },
  { tag: tags.propertyName, color: "var(--hljs-builtin)" },
  { tag: [tags.operator, tags.punctuation], color: "var(--hljs-fg)" },
  { tag: tags.meta, color: "var(--hljs-meta)" },
];
