import type { CompletionSource } from "@codemirror/autocomplete";
import { EditorState, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { useI18n } from "alepha/react/i18n";
import {
  type MouseEvent as ReactMouseEvent,
  useEffect,
  useId,
  useRef,
} from "react";

import { useToast } from "../core/useToast.tsx";
import { createMarkdownExtensions } from "./codeMirrorSetup.ts";
import {
  type ImageUploadResult,
  insertAtCursor,
  uploadMarkdown,
} from "./insertAtCursor.ts";
import { minimalChange } from "./minimalChange.ts";

import "./MarkdownEditor.css";

export interface CodeMirrorEditorProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  minHeight?: number;
  readOnly?: boolean;
  /**
   * Show the numbered gutter. Read on mount.
   */
  lineNumbers?: boolean;
  /**
   * CodeMirror completion sources. Presence decides whether autocompletion is
   * mounted; sources are read through a ref so changing array identity does
   * not rebuild the editor.
   */
  completionSources?: CompletionSource[];
  /**
   * Additional CodeMirror extensions appended after the default markdown
   * setup. Read on mount.
   */
  extensions?: Extension[];
  /**
   * Uploads a pasted or dropped image and resolves to the reference to embed
   * at the caret, or to the whole markdown to insert there. When omitted, paste and drop keep CodeMirror's
   * default behaviour.
   */
  imageUploadHandler?: (file: File) => Promise<ImageUploadResult>;
  /**
   * Called with the live `EditorView` on mount and `null` on unmount.
   */
  onViewReady?: (view: EditorView | null) => void;
}

/**
 * CodeMirror 6 raw-markdown editor surface.
 */
export const CodeMirrorEditor = (props: CodeMirrorEditorProps) => {
  const { tr } = useI18n();
  const hintId = useId();
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(props.onChange);
  onChangeRef.current = props.onChange;
  const completionSourcesRef = useRef(props.completionSources);
  completionSourcesRef.current = props.completionSources;
  const onViewReadyRef = useRef(props.onViewReady);
  onViewReadyRef.current = props.onViewReady;
  const imageUploadRef = useRef(props.imageUploadHandler);
  imageUploadRef.current = props.imageUploadHandler;
  const toaster = useToast();
  const failedRef = useRef<(error: unknown) => void>(() => {});
  failedRef.current = (error) => {
    toaster.error(error instanceof Error ? error.message : String(error));
  };

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: props.value,
        extensions: [
          ...createMarkdownExtensions({
            placeholder: props.placeholder,
            readOnly: props.readOnly,
            lineNumbers: props.lineNumbers,
            extensions: props.extensions,
            completionSources: completionSourcesRef.current?.length
              ? [
                  (context) => {
                    for (const source of completionSourcesRef.current ?? []) {
                      const result = source(context);
                      if (result) return result;
                    }
                    return null;
                  },
                ]
              : undefined,
          }),
          EditorView.contentAttributes.of({ "aria-describedby": hintId }),
          EditorView.updateListener.of((update) => {
            if (!update.docChanged) return;
            onChangeRef.current(update.state.doc.toString());
          }),
          EditorView.domEventHandlers({
            paste: (event, editorView) => {
              const upload = imageUploadRef.current;
              if (!upload) return false;
              const file = Array.from(event.clipboardData?.items ?? [])
                .find(
                  (item) =>
                    item.kind === "file" && item.type.startsWith("image/"),
                )
                ?.getAsFile();
              if (!file) return false;
              event.preventDefault();
              void upload(file).then(
                (reference) => {
                  insertAtCursor(
                    editorView,
                    uploadMarkdown(file.name, reference),
                  );
                },
                (error) => failedRef.current(error),
              );
              return true;
            },
            drop: (event, editorView) => {
              const upload = imageUploadRef.current;
              if (!upload) return false;
              const file = Array.from(event.dataTransfer?.files ?? []).find(
                (candidate) => candidate.type.startsWith("image/"),
              );
              if (!file) return false;
              event.preventDefault();
              void upload(file).then(
                (reference) => {
                  insertAtCursor(
                    editorView,
                    uploadMarkdown(file.name, reference),
                  );
                },
                (error) => failedRef.current(error),
              );
              return true;
            },
          }),
        ],
      }),
    });

    viewRef.current = view;
    onViewReadyRef.current?.(view);

    return () => {
      onViewReadyRef.current?.(null);
      view.destroy();
      viewRef.current = null;
    };
  }, []);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current === props.value) return;
    view.dispatch({ changes: minimalChange(current, props.value) });
  }, [props.value]);

  const focusEnd = (event: ReactMouseEvent<HTMLDivElement>) => {
    const view = viewRef.current;
    if (!view || (event.target as HTMLElement).closest(".cm-content")) return;
    event.preventDefault();
    view.focus();
    view.dispatch({ selection: { anchor: view.state.doc.length } });
  };

  return (
    <>
      <p id={hintId} className="sr-only">
        {tr("markdownEditor.tabHint", {
          default:
            "Tab indents. Press Escape, then Tab, to move focus out of the editor.",
        })}
      </p>
      {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions */}
      <div
        ref={hostRef}
        onMouseDown={focusEnd}
        className="min-w-0 [&>.cm-editor]:[min-height:inherit]"
        style={props.minHeight ? { minHeight: props.minHeight } : undefined}
      />
    </>
  );
};
