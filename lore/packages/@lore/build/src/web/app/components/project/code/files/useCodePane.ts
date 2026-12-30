import { useStore } from "alepha/react";

import { codeDrawerAtom } from "../../../../atoms/codeDrawerAtom.ts";
import { codeFilesAtom } from "../../../../atoms/codeFilesAtom.ts";

/**
 * From how wide a window each pane has a column of its own; below, it is
 * drawn over the file. The panes' classes say the same widths.
 */
const WIDE = { tree: "(min-width: 900px)", details: "(min-width: 1200px)" };

/**
 * One pane beside a file or a diff: shown as a column on a wide window, which is
 * remembered, and as a drawer on a narrow one, which is not.
 */
export const useCodePane = (
  pane: "tree" | "details",
): {
  column: boolean;
  drawer: boolean;
  open: () => void;
  toggle: () => void;
  close: () => void;
} => {
  const [layout, setLayout] = useStore(codeFilesAtom);
  const [drawer, setDrawer] = useStore(codeDrawerAtom);
  return {
    column: layout[pane],
    drawer: drawer.open === pane,
    close: () => setDrawer({}),
    open: () => {
      if (window.matchMedia(WIDE[pane]).matches) {
        setLayout({ ...layout, [pane]: true });
      } else {
        setDrawer({ open: pane });
      }
    },
    toggle: () => {
      if (window.matchMedia(WIDE[pane]).matches) {
        setLayout({ ...layout, [pane]: !layout[pane] });
      } else {
        setDrawer(drawer.open === pane ? {} : { open: pane });
      }
    },
  };
};
