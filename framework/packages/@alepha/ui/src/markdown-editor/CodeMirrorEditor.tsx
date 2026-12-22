import type { CompletionSource } from "@codemirror/autocomplete";
import { syntaxHighlighting } from "@codemirror/language";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { useI18n } from "alepha/react/i18n";
import {
  type MouseEvent as ReactMouseEvent,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";

import { useToast } from "../core/useToast.tsx";
import {
  createMarkdownExtensions,
  markdownHighlightStyle,
} from "./codeMirrorSetup.ts";
import {
  createEditorControls,
  type MarkdownEditorControls,
} from "./createEditorControls.ts";
import {
  type ImageUploadResult,
  insertAtCursor,
  uploadMarkdown,
} from "./insertAtCursor.ts";
import LiveBlocks from "./live/LiveBlocks.tsx";
import { LiveBlockStore } from "./live/LiveBlockStore.ts";
import { refreshLivePreview } from "./live/liveInline.ts";
import { livePreview } from "./live/livePreview.ts";
import type { LivePreviewOptions } from "./live/LivePreviewOptions.ts";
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
   * Draws the markdown as it reads, and shows the source of the cursor's
   * line only. Absent, the editor shows raw markdown. It can be switched
   * while mounted: the undo history, the cursor and the scroll stay.
   */
  live?: LivePreviewOptions;
  /**
   * Uploads a pasted or dropped image and resolves to the reference to embed
   * at the caret, or to the whole markdown to insert there. When omitted, paste and drop keep CodeMirror's
   * default behaviour.
   */
  imageUploadHandler?: (file: File) => Promise<ImageUploadResult>;
  /**
   * Called with the live `EditorView` on mount and `null` on unmount.
   */
  onViewReady?: (
    view: EditorView | null,
    controls?: MarkdownEditorControls,
  ) => void;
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

  const [view, setView] = useState<EditorView | null>(null);
  const [face] = useState(() => new Compartment());
  const [blocks] = useState(() => new LiveBlockStore());
  const liveRef = useRef(props.live);
  liveRef.current = props.live;
  const live = props.live !== undefined;
  const faceExtension = () =>
    liveRef.current
      ? livePreview(blocks, () => liveRef.current ?? {})
      : syntaxHighlighting(markdownHighlightStyle);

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
            highlight: false,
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
          face.of(faceExtension()),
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
    setView(view);
    onViewReadyRef.current?.(view, createEditorControls(view));

    return () => {
      onViewReadyRef.current?.(null);
      view.destroy();
      viewRef.current = null;
    };
  }, []);

  const mounted = useRef(live);
  useEffect(() => {
    if (mounted.current === live) return;
    mounted.current = live;
    viewRef.current?.dispatch({ effects: face.reconfigure(faceExtension()) });
  }, [live]);

  useEffect(() => {
    if (!live) return;
    viewRef.current?.dispatch({ effects: refreshLivePreview.of(null) });
  }, [live, props.live?.resolve, props.live?.renderBlock]);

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
      {props.live && (
        <LiveBlocks store={blocks} options={props.live} view={view} />
      )}
    </>
  );
};
