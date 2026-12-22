import { Button } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import { TextQuote } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

export interface AssistantQuotableProps {
  /**
   * Called with the selected text when the reader clicks Quote.
   */
  onQuote: (text: string) => void;
  children: ReactNode;
}

/**
 * Wraps one chat message so a selection inside it offers a floating **Quote**
 * button above it (#Q5755), as the folio editor's selection toolbar waits
 * for mouseup (#Q1991): shown once the mouse is released over a selection
 * that starts and ends in the message, hidden when the selection collapses,
 * leaves it, or the page scrolls. The button sits in `document.body`, fixed,
 * so no scrolling container clips it.
 */
const AssistantQuotable = (props: AssistantQuotableProps) => {
  const { tr } = useI18n();
  const root = useRef<HTMLDivElement>(null);
  const [popup, setPopup] = useState<
    { text: string; top: number; left: number } | undefined
  >();

  const selectionInside = () => {
    const selection = window.getSelection();
    const element = root.current;
    if (!selection || selection.isCollapsed || !element) return undefined;
    if (
      !selection.anchorNode ||
      !selection.focusNode ||
      !element.contains(selection.anchorNode) ||
      !element.contains(selection.focusNode)
    ) {
      return undefined;
    }
    const text = selection.toString().trim();
    return text ? { selection, text } : undefined;
  };

  const show = () => {
    const found = selectionInside();
    if (!found || found.selection.rangeCount === 0) {
      setPopup(undefined);
      return;
    }
    const range = found.selection.getRangeAt(0);
    // A range without layout (no `getBoundingClientRect`, as in jsdom) falls
    // back to the message's own box.
    const rect =
      typeof range.getBoundingClientRect === "function"
        ? range.getBoundingClientRect()
        : root.current!.getBoundingClientRect();
    setPopup({
      text: found.text,
      top: rect.top,
      left: rect.left + rect.width / 2,
    });
  };

  const showRef = useRef(show);
  showRef.current = show;
  // Listened to, not a prop: the message is no control, only the place a
  // selection ends. After the browser settles the selection it ended.
  useEffect(() => {
    const element = root.current;
    if (!element) return;
    const onMouseUp = () => window.setTimeout(() => showRef.current(), 0);
    element.addEventListener("mouseup", onMouseUp);
    return () => element.removeEventListener("mouseup", onMouseUp);
  }, []);

  useEffect(() => {
    if (!popup) return;
    const onSelectionChange = () => {
      if (!selectionInside()) setPopup(undefined);
    };
    const onScroll = () => setPopup(undefined);
    document.addEventListener("selectionchange", onSelectionChange);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("selectionchange", onSelectionChange);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [popup]);

  return (
    <div ref={root} data-testid="assistant-quotable">
      {props.children}
      {popup &&
        createPortal(
          <div
            data-testid="assistant-quote-popup"
            className="fixed z-50 -translate-x-1/2 -translate-y-full pb-1.5"
            style={{ top: popup.top, left: popup.left }}
          >
            {/* The opaque fill is this box's, never the button's: a button's
                hover is a translucent tint, which needs one under it. */}
            <div className="bg-popover border-border rounded-md border shadow-md">
              <Button
                type="button"
                size="sm"
                variant="minimal"
                data-testid="assistant-quote-action"
                className="h-6.5 gap-1.5 px-2 text-xs"
                // Keep the selection: a mouse down would collapse it first.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  props.onQuote(popup.text);
                  window.getSelection()?.removeAllRanges();
                  setPopup(undefined);
                }}
              >
                <TextQuote className="size-3.5" />
                {tr("assistant.quote.action")}
              </Button>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
};

export default AssistantQuotable;
