import { lazy, Suspense, useSyncExternalStore } from "react";

import { cn } from "../core/utils.ts";
import type { MarkdownEditorInnerProps } from "./MarkdownEditorInner.client.tsx";

export type MarkdownEditorProps = MarkdownEditorInnerProps;

const loadInner = () => import("./MarkdownEditorInner.client.tsx");

const Inner = lazy(loadInner);

/**
 * Preload the browser-only CodeMirror editor chunk before the editor renders.
 * Idempotent: repeat calls reuse the same in-flight module promise.
 */
export const preloadMarkdownEditor = (): void => {
  void loadInner();
};

const emptySubscribe = () => () => {};

/**
 * Lazy, client-only CodeMirror 6 markdown editor with view, edit, and
 * side-by-side preview modes. Renders a layout-matched placeholder during SSR
 * so CodeMirror stays out of server bundles.
 */
export const MarkdownEditor = (props: MarkdownEditorProps) => {
  const isClient = useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false,
  );

  const placeholder = (
    <div
      className={cn(
        "alepha-md-view min-h-64",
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
