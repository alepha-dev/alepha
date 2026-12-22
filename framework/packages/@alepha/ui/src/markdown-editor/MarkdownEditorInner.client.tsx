import type { CompletionSource } from "@codemirror/autocomplete";
import type { Extension } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { useState } from "react";

import { cn } from "../core/utils.ts";
import { MarkdownView } from "../markdown/MarkdownView.tsx";
import { CodeMirrorEditor } from "./CodeMirrorEditor.tsx";
import type { MarkdownEditorControls } from "./createEditorControls.ts";
import type { ImageUploadResult } from "./insertAtCursor.ts";
import type { LivePreviewOptions } from "./live/LivePreviewOptions.ts";
import { MarkdownFormatToolbar } from "./MarkdownFormatToolbar.tsx";
import { MarkdownSelectionToolbar } from "./MarkdownSelectionToolbar.tsx";
import { MarkdownToolbarBand } from "./MarkdownToolbarBand.tsx";

/**
 * Rendered (`view`), raw (`edit`), both side by side (`both`), or rendered
 * and edited in place (`live`): only the cursor's line shows its markdown.
 */
export type MarkdownEditorMode = "view" | "edit" | "both" | "live";

export interface MarkdownEditorInnerProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  /**
   * Freeze edits in CodeMirror without masking the control as disabled.
   */
  readOnly?: boolean;
  minHeight?: number;
  /**
   * Show the numbered source-line gutter in edit mode.
   */
  lineNumbers?: boolean;
  /**
   * Controlled display mode. Defaults to `"view"`.
   */
  mode?: MarkdownEditorMode;
  /**
   * Uploads a pasted or dropped image and resolves to the reference to embed,
   * or to the whole markdown to insert.
   */
  imageUploadHandler?: (file: File) => Promise<ImageUploadResult>;
  /**
   * Hands every pasted or dropped file to `imageUploadHandler`, not only
   * images.
   */
  uploadAnyFile?: boolean;
  /**
   * CodeMirror completion sources plugged into autocompletion when non-empty.
   */
  completionSources?: CompletionSource[];
  /**
   * Additional CodeMirror extensions appended after the default markdown setup.
   */
  extensions?: Extension[];
  /**
   * Markdown string rendered in view mode instead of `value` (for example,
   * after resolving custom link or attachment tokens). Edit mode always edits
   * `value`.
   */
  viewContent?: string;
  /**
   * How `live` mode reads the app's own references. Read in that mode only.
   */
  live?: LivePreviewOptions;
  /**
   * `"bare"` removes the outer input border, radius, and padding.
   */
  variant?: "framed" | "bare";
  /**
   * Render the fixed formatting toolbar above the editor in edit mode (and a
   * matching empty band in view mode so toggling preview does not shift layout).
   */
  formatToolbar?: boolean;
  /**
   * Extra class name applied to the edit pane container.
   */
  editClassName?: string;
  /**
   * Extra class name applied to the view pane container.
   */
  viewClassName?: string;
  onViewReady?: (
    view: EditorView | null,
    controls?: MarkdownEditorControls,
  ) => void;
}

const NO_REFERENCES: LivePreviewOptions = {};

/**
 * Client-only implementation behind `MarkdownEditor`'s lazy boundary.
 */
const MarkdownEditorInner = (props: MarkdownEditorInnerProps) => {
  const [view, setView] = useState<EditorView | null>(null);

  const bare = props.variant === "bare";
  const frame = bare
    ? ""
    : "border-border dark:bg-input/30 rounded-lg border bg-transparent p-3";
  const editFrame = bare
    ? ""
    : `${frame} hover:border-border-hover focus-within:border-ring focus-within:ring-ring/50 transition-[color,box-shadow,border-color] focus-within:ring-3`;

  if (props.mode && props.mode !== "view") {
    const editor = (
      <div
        className={cn("alepha-md-edit min-w-0", editFrame, props.editClassName)}
      >
        {view && <MarkdownSelectionToolbar view={view} />}
        {props.formatToolbar &&
          (view ? (
            <MarkdownFormatToolbar view={view} flush={!bare} />
          ) : (
            <MarkdownToolbarBand flush={!bare} />
          ))}
        <CodeMirrorEditor
          value={props.value}
          onChange={props.onChange}
          placeholder={props.placeholder}
          readOnly={props.readOnly}
          minHeight={props.minHeight}
          lineNumbers={props.lineNumbers}
          imageUploadHandler={props.imageUploadHandler}
          uploadAnyFile={props.uploadAnyFile}
          completionSources={props.completionSources}
          extensions={props.extensions}
          live={
            props.mode === "live" ? (props.live ?? NO_REFERENCES) : undefined
          }
          onViewReady={(next, controls) => {
            setView(next);
            props.onViewReady?.(next, controls);
          }}
        />
      </div>
    );
    if (props.mode !== "both") return editor;
    return (
      <div
        data-slot="markdown-both"
        className={
          bare
            ? "grid min-w-0 grid-cols-1 gap-6 lg:grid-cols-2 lg:gap-0"
            : "grid min-w-0 grid-cols-1 gap-6 lg:grid-cols-2"
        }
      >
        {bare ? <div className="min-w-0 lg:pe-6">{editor}</div> : editor}
        <div
          data-slot="markdown-both-preview"
          className={cn(
            "alepha-md-view min-w-0",
            bare ? "border-border lg:border-s lg:ps-6" : frame,
            props.viewClassName,
          )}
        >
          <MarkdownView content={props.viewContent ?? props.value} />
        </div>
      </div>
    );
  }

  return (
    <div
      className={cn("alepha-md-view min-w-0", frame, props.viewClassName)}
      style={props.minHeight ? { minHeight: props.minHeight } : undefined}
    >
      {props.formatToolbar && <MarkdownToolbarBand flush={!bare} />}
      <MarkdownView content={props.viewContent ?? props.value} />
    </div>
  );
};

export default MarkdownEditorInner;
