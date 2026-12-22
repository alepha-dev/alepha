import type { EditorView } from "@codemirror/view";
import { useEffect, useRef } from "react";

import { MarkdownView } from "../../markdown/MarkdownView.tsx";
import type { LivePreviewOptions } from "./LivePreviewOptions.ts";

export interface LiveBlockViewProps {
  source: string;
  options: LivePreviewOptions;
  view: EditorView | null;
}

/**
 * One table, diagram or embed. It tells the editor when its height changes,
 * or a click below it would land on the wrong line.
 */
const LiveBlockView = (props: LiveBlockViewProps) => {
  const ref = useRef<HTMLDivElement>(null);
  const { view } = props;

  useEffect(() => {
    const element = ref.current;
    if (!element || !view || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => view.requestMeasure());
    observer.observe(element);
    return () => observer.disconnect();
  }, [view]);

  return (
    <div ref={ref} className="flow-root">
      {props.options.renderBlock?.(props.source) ?? (
        <MarkdownView
          content={props.options.resolve?.(props.source) ?? props.source}
        />
      )}
    </div>
  );
};

export default LiveBlockView;
