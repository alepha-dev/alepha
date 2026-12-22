import { Button } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import { Bot, Link2, Plus, X } from "lucide-react";

export interface CodeSelectionBarProps {
  range: [number, number];
  density: "page" | "panel";
  /**
   * What the selection can be used for: an action left out is one this
   * reader, or this place, does not have.
   */
  onCopyLink?: () => void;
  onAsk?: () => void;
  /**
   * Whom it asks: Lore, unless the file is beside another bot.
   */
  askLabel?: string;
  onQuest?: () => void;
  onClear: () => void;
}

/**
 * What to do with the selected lines, floating over the foot of the file.
 */
const CodeSelectionBar = (props: CodeSelectionBarProps) => {
  const { tr } = useI18n();
  const [from, to] = props.range;
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-3 z-10 flex justify-center px-2">
      <div
        role="toolbar"
        aria-label={tr("code.selection.label")}
        data-testid="code-selection"
        className="bg-popover pointer-events-auto flex max-w-full items-center gap-1 rounded-xl border p-1 ps-3 shadow-lg"
      >
        <span className="text-muted-foreground me-1 font-mono text-xs whitespace-nowrap">
          {from === to ? `L${from}` : `L${from}-${to}`}
        </span>
        {props.onCopyLink && (
          <Button
            size="sm"
            variant="minimal"
            aria-label={tr("code.selection.copy")}
            onClick={props.onCopyLink}
          >
            <Link2 />
            {props.density === "page" && (
              <span className="max-sm:hidden">{tr("code.selection.copy")}</span>
            )}
          </Button>
        )}
        {props.onAsk && (
          <Button size="sm" variant="minimal" onClick={props.onAsk}>
            <Bot />
            {props.askLabel ?? tr("code.selection.ask")}
          </Button>
        )}
        {props.onQuest && (
          <Button size="sm" variant="minimal" onClick={props.onQuest}>
            <Plus />
            {tr("code.selection.quest")}
          </Button>
        )}
        <Button
          size="icon-sm"
          variant="minimal"
          aria-label={tr("code.selection.clear")}
          onClick={props.onClear}
        >
          <X />
        </Button>
      </div>
    </div>
  );
};

export default CodeSelectionBar;
