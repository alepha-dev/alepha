/**
 * CodeMirror 6 raw-markdown editor with view, edit, and side-by-side preview
 * modes, formatting toolbars, and pure document transforms.
 *
 * Opt-in subpath: requires the `@codemirror/*` and `@lezer/highlight` optional
 * peer dependencies. CodeMirror is loaded lazily behind a `.client` boundary
 * so SSR server bundles carry none of it.
 *
 * @module alepha.ui.markdown-editor
 */

export type { MarkdownExtensionOptions } from "./codeMirrorSetup.ts";
export type { MarkdownEditorControls } from "./createEditorControls.ts";
export {
  buildInsertion,
  type ImageUploadResult,
  imageMarkdown,
  insertAtCursor,
  uploadMarkdown,
} from "./insertAtCursor.ts";
export type { LivePreviewOptions } from "./live/LivePreviewOptions.ts";
export {
  type MarkdownCommandId,
  markdownCommands,
} from "./markdownCommands.ts";
export {
  MarkdownEditor,
  type MarkdownEditorProps,
  preloadMarkdownEditor,
} from "./MarkdownEditor.tsx";
export type {
  MarkdownEditorInnerProps,
  MarkdownEditorMode,
} from "./MarkdownEditorInner.client.tsx";
export {
  MarkdownFormatToolbar,
  type MarkdownFormatToolbarProps,
} from "./MarkdownFormatToolbar.tsx";
export {
  MarkdownModeToggle,
  type MarkdownModeToggleProps,
} from "./MarkdownModeToggle.tsx";
export {
  MarkdownSelectionToolbar,
  type MarkdownSelectionToolbarProps,
} from "./MarkdownSelectionToolbar.tsx";
export {
  MarkdownToolbarBand,
  type MarkdownToolbarBandProps,
} from "./MarkdownToolbarBand.tsx";
export {
  MARKDOWN_TOOLBAR_GROUPS,
  type MarkdownToolbarAction,
  type MarkdownToolbarActionId,
  markdownToolbarLabel,
} from "./markdownToolbarActions.ts";
export {
  DIAGRAM_BLOCK,
  insertBlock,
  TABLE_BLOCK,
  toggleFencedCode,
  toggleInlineMarker,
  toggleLinePrefix,
  wrapAsLink,
} from "./markdownTransforms.ts";
export {
  createSlashCompletion,
  type SlashMenuItem,
} from "./slashCompletion.ts";
