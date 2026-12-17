import { cn } from "@alepha/ui";
import { preloadMarkdownEditor as preloadUiMarkdownEditor } from "@alepha/ui/markdown-editor";
import { lazy, Suspense, useSyncExternalStore } from "react";

import type { LoreMarkdownEditorProps } from "./LoreMarkdownEditor.client.tsx";

export type MarkdownEditorProps = LoreMarkdownEditorProps;

const loadInner = () => import("./LoreMarkdownEditor.client.tsx");

const Inner = lazy(loadInner);

/**
 * Warm both the Lore completion wrapper and `@alepha/ui/markdown-editor`'s
 * CodeMirror chunk before the editor renders.
 */
export const preloadMarkdownEditor = (): void => {
  void loadInner();
  preloadUiMarkdownEditor();
};

const emptySubscribe = () => () => {};

/**
 * Lore's markdown editor surface: wraps `@alepha/ui/markdown-editor` behind a
 * client-only boundary so `@codemirror/autocomplete` used by Lore's completion
 * sources stays out of the server bundle too.
 */
const MarkdownEditor = (props: MarkdownEditorProps) => {
  const isClient = useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false,
  );

  const placeholder = (
    <div
      className={cn(
        "lore-md-view min-h-64",
        props.variant === "bare"
          ? undefined
          : "border-border dark:bg-input/30 rounded-lg border bg-transparent p-3",
        props.viewClassName,
      )}
      style={props.minHeight ? { minHeight: props.minHeight } : undefined}
    />
  );

  if (!isClient) {
    return placeholder;
  }

  return (
    <Suspense fallback={placeholder}>
      <Inner {...props} />
    </Suspense>
  );
};

export default MarkdownEditor;
