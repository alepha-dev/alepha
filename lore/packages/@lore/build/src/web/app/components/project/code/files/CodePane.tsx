import { cn } from "@alepha/ui";
import type { I18n } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { type ReactNode, useEffect, useRef } from "react";

import { useCodePane } from "./useCodePane.ts";

export interface CodePaneProps {
  pane: "tree" | "details";
  label: string;
  /**
   * In pixels.
   */
  width: number;
  children: ReactNode;
  "data-testid"?: string;
}

/**
 * A pane beside a file or a diff (`useCodePane`): a column on a wide window,
 * and drawn over the page on a narrow one, where a click beside it or Escape
 * closes it. Its parent is `relative`.
 */
const CodePane = (props: CodePaneProps) => {
  const { tr } = useI18n<I18n, "en">();
  const pane = useCodePane(props.pane);
  const close = useRef(pane.close);
  close.current = pane.close;
  useEffect(() => {
    if (!pane.drawer) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") close.current();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [pane.drawer]);
  const style = STYLES[props.pane];
  return (
    <>
      {pane.drawer && (
        <button
          type="button"
          aria-label={tr("code.pane.close")}
          onClick={pane.close}
          className={cn("absolute inset-0 z-20 bg-black/25", style.backdrop)}
        />
      )}
      <aside
        aria-label={props.label}
        data-testid={props["data-testid"]}
        style={{ width: props.width }}
        className={cn(
          "bg-background relative flex max-w-[85vw] shrink-0 flex-col",
          style.pane,
          !pane.column && style.noColumn,
          !pane.drawer && style.noDrawer,
        )}
      >
        {props.children}
      </aside>
    </>
  );
};

export default CodePane;

/**
 * The widths are `useCodePane`'s.
 */
const STYLES = {
  tree: {
    pane: "border-e max-[899px]:absolute max-[899px]:inset-y-0 max-[899px]:start-0 max-[899px]:z-30 max-[899px]:shadow-xl",
    noColumn: "min-[900px]:hidden",
    noDrawer: "max-[899px]:hidden",
    backdrop: "min-[900px]:hidden",
  },
  details: {
    pane: "border-s max-[1199px]:absolute max-[1199px]:inset-y-0 max-[1199px]:end-0 max-[1199px]:z-30 max-[1199px]:shadow-xl",
    noColumn: "min-[1200px]:hidden",
    noDrawer: "max-[1199px]:hidden",
    backdrop: "min-[1200px]:hidden",
  },
};
