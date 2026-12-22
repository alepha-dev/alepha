import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { tags } from "@lezer/highlight";

import { codeHighlightSpecs } from "../codeHighlightSpecs.ts";
import { liveBlocks } from "./liveBlocksExtension.ts";
import type { LiveBlockStore } from "./LiveBlockStore.ts";
import { liveInline } from "./liveInline.ts";
import { liveMouse } from "./liveMouse.ts";
import type { LivePreviewOptions } from "./LivePreviewOptions.ts";
import { liveSource } from "./liveSource.ts";

/**
 * Only what the decorations do not style: weight, slant, the syntax on the
 * cursor's line, and the code in a fence.
 */
const liveHighlightStyle = HighlightStyle.define([
  { tag: tags.strong, fontWeight: "700" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.strikethrough, textDecoration: "line-through" },
  {
    tag: [tags.processingInstruction, tags.url, tags.contentSeparator],
    color: "var(--color-muted-foreground)",
    fontWeight: "400",
  },
  ...codeHighlightSpecs,
]);

/**
 * Draws the markdown as it reads and keeps it editable: the source of a line
 * shows only while the selection is on it. The document is never rewritten,
 * so opening a text and leaving it changes nothing.
 */
export const livePreview = (
  store: LiveBlockStore,
  options: () => LivePreviewOptions,
): Extension => [
  liveSource,
  liveBlocks(store, options),
  liveInline(options),
  liveMouse,
  syntaxHighlighting(liveHighlightStyle),
  EditorView.editorAttributes.of({ class: "alepha-live" }),
];
