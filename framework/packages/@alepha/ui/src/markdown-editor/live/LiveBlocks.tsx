import type { EditorView } from "@codemirror/view";
import { useSyncExternalStore } from "react";
import { createPortal } from "react-dom";

import type { LiveBlockStore } from "./LiveBlockStore.ts";
import LiveBlockView from "./LiveBlockView.tsx";
import type { LivePreviewOptions } from "./LivePreviewOptions.ts";

export interface LiveBlocksProps {
  store: LiveBlockStore;
  options: LivePreviewOptions;
  view: EditorView | null;
}

/**
 * Renders each block of a live preview into the element CodeMirror gave it.
 */
const LiveBlocks = (props: LiveBlocksProps) => {
  const blocks = useSyncExternalStore(
    props.store.subscribe,
    props.store.snapshot,
    props.store.snapshot,
  );
  return blocks.map((block) =>
    createPortal(
      <LiveBlockView
        source={block.source}
        options={props.options}
        view={props.view}
      />,
      block.element,
      String(block.id),
    ),
  );
};

export default LiveBlocks;
