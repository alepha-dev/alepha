import {
  acceptCompletion,
  autocompletion,
  type CompletionSource,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
} from "@codemirror/autocomplete";
import {
  copyLineDown,
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
} from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { search, searchKeymap } from "@codemirror/search";
// `EditorState` is imported as a value because `EditorState.readOnly` is a
// runtime facet.
import { EditorState, type Extension } from "@codemirror/state";
import {
  EditorView,
  keymap,
  lineNumbers,
  placeholder as placeholderExtension,
} from "@codemirror/view";
import { tags } from "@lezer/highlight";

import { fenceBlockHighlight } from "./fenceDecorations.ts";

export interface MarkdownExtensionOptions {
  placeholder?: string;
  readOnly?: boolean;
  /**
   * Extra completion sources for CodeMirror autocompletion. Absent or empty
   * means the autocompletion extension is not mounted.
   */
  completionSources?: CompletionSource[];
  /**
   * Show the numbered source-line gutter. Off by default.
   */
  lineNumbers?: boolean;
  /**
   * Additional CodeMirror extensions appended after the default setup.
   */
  extensions?: Extension[];
}

/**
 * Markdown and nested code fence syntax highlighting built on the theme CSS
 * variables and `MarkdownView.css` `--hljs-*` palette so edit and preview
 * stay visually aligned in both light and dark modes.
 */
const markdownHighlightStyle = HighlightStyle.define([
  { tag: tags.heading1, fontWeight: "600", fontSize: "1.3em" },
  { tag: tags.heading2, fontWeight: "600", fontSize: "1.15em" },
  {
    tag: [tags.heading3, tags.heading4, tags.heading5, tags.heading6],
    fontWeight: "600",
  },
  { tag: tags.strong, fontWeight: "700" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.strikethrough, textDecoration: "line-through" },
  {
    tag: [tags.link, tags.url],
    color: "var(--color-primary)",
    textDecoration: "underline",
  },
  { tag: tags.monospace, color: "var(--color-primary)" },
  {
    tag: tags.quote,
    color: "var(--color-muted-foreground)",
    fontStyle: "italic",
  },
  { tag: tags.list, color: "var(--color-muted-foreground)" },
  { tag: tags.contentSeparator, color: "var(--color-muted-foreground)" },
  {
    tag: tags.processingInstruction,
    color: "var(--color-muted-foreground)",
    opacity: "0.6",
  },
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
]);

const markdownTheme = EditorView.theme({
  "&": {
    backgroundColor: "transparent",
    color: "var(--color-foreground)",
    fontSize: "14px",
  },
  "&.cm-focused": { outline: "none" },
  ".cm-content": {
    fontFamily: "var(--font-mono)",
    padding: "0",
    caretColor: "var(--color-foreground)",
  },
  ".cm-line": { padding: "0" },
  ".cm-placeholder": { color: "var(--color-muted-foreground)" },
  "::selection": {
    backgroundColor:
      "color-mix(in oklch, var(--color-primary) 35%, transparent)",
  },
  ".cm-panels": {
    backgroundColor: "var(--color-popover)",
    color: "var(--color-popover-foreground)",
    border: "1px solid var(--color-border)",
  },
  ".cm-panel.cm-search": {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: "0.375rem",
    padding: "0.375rem 1.75rem 0.375rem 0.5rem",
    fontFamily: "var(--font-sans)",
    fontSize: "12px",
    "& br": { display: "none" },
    "& .cm-textfield": {
      margin: "0",
      height: "1.75rem",
      fontSize: "12px",
      color: "var(--color-foreground)",
      backgroundColor: "var(--color-background)",
      border: "1px solid var(--color-border)",
      borderRadius: "var(--radius-md)",
      padding: "0 0.5rem",
      outline: "none",
    },
    "& .cm-textfield:focus-visible": {
      borderColor: "var(--color-ring)",
      boxShadow:
        "0 0 0 3px color-mix(in oklch, var(--color-ring) 50%, transparent)",
    },
    "& .cm-button": {
      margin: "0",
      height: "1.75rem",
      fontSize: "12px",
      lineHeight: "1",
      padding: "0 0.625rem",
      color: "var(--color-foreground)",
      backgroundColor: "transparent",
      backgroundImage: "none",
      border: "1px solid var(--color-border)",
      borderRadius: "var(--radius-md)",
      cursor: "pointer",
    },
    "& .cm-button:hover": {
      backgroundColor: "var(--color-accent)",
      color: "var(--color-accent-foreground)",
    },
    "& .cm-button:active": { backgroundImage: "none" },
    "& label": {
      margin: "0",
      display: "inline-flex",
      alignItems: "center",
      gap: "0.25rem",
      fontSize: "11px",
      color: "var(--color-muted-foreground)",
      whiteSpace: "nowrap",
      cursor: "pointer",
    },
    "& input[type=checkbox]": {
      margin: "0",
      accentColor: "var(--color-primary)",
      cursor: "pointer",
    },
    "& [name=close]": {
      top: "0.25rem",
      right: "0.375rem",
      fontSize: "16px",
      lineHeight: "1",
      color: "var(--color-muted-foreground)",
      cursor: "pointer",
    },
    "& [name=close]:hover": { color: "var(--color-foreground)" },
  },
  ".cm-content .cm-searchMatch": {
    backgroundColor: "oklch(0.696 0.17 162.48 / 32%)",
  },
  ".cm-content .cm-searchMatch.cm-searchMatch-selected": {
    backgroundColor: "oklch(0.696 0.17 162.48)",
    color: "oklch(0.16 0 0)",
  },
  ".cm-gutters": {
    backgroundColor: "transparent",
    borderRight: "1px solid var(--color-border)",
    color: "var(--color-muted-foreground)",
    fontFamily: "var(--font-mono)",
    fontSize: "0.85em",
    opacity: "0.6",
    userSelect: "none",
  },
  ".cm-lineNumbers .cm-gutterElement": {
    padding: "0 0.5rem 0 0.25rem",
    minWidth: "2.25rem",
  },
  ".cm-activeLineGutter": { backgroundColor: "transparent" },
});

/**
 * Build the CodeMirror extension list for a markdown editing surface.
 *
 * Kept separate from the component so tests can verify extensions against a
 * bare `EditorState` without mounting a layout-dependent `EditorView`.
 */
export const createMarkdownExtensions = (
  options: MarkdownExtensionOptions,
): Extension[] => {
  const extensions: Extension[] = [
    // `drawSelection()` and `highlightActiveLine()` are deliberately omitted
    // so the browser draws its native caret/selection and prose has no
    // code-editor active-line stripe.
    history(),
    search({ top: true }),
    EditorView.lineWrapping,
    markdown({ base: markdownLanguage, codeLanguages: languages }),
    syntaxHighlighting(markdownHighlightStyle),
    fenceBlockHighlight,
    closeBrackets(),
    markdownTheme,
    keymap.of([
      ...closeBracketsKeymap,
      ...defaultKeymap,
      ...historyKeymap,
      // Stay ahead of `searchKeymap`, which also binds Mod-d.
      { key: "Mod-d", run: copyLineDown },
      ...searchKeymap,
      ...completionKeymap,
      // Accept an open completion on Tab before falling through to indent.
      // Escape-then-Tab stays handled by CodeMirror's built-in tab-focus mode
      // so the editor never becomes a keyboard trap (WCAG 2.1.2).
      { key: "Tab", run: acceptCompletion },
      indentWithTab,
    ]),
  ];

  if (options.lineNumbers) {
    extensions.push(lineNumbers());
  }

  if (options.placeholder) {
    extensions.push(placeholderExtension(options.placeholder));
  }

  if (options.completionSources?.length) {
    extensions.push(
      autocompletion({
        override: options.completionSources,
        closeOnBlur: true,
      }),
    );
  }

  if (options.readOnly) {
    extensions.push(EditorState.readOnly.of(true));
  }

  if (options.extensions?.length) {
    extensions.push(...options.extensions);
  }

  return extensions;
};
