import { Badge, cn } from "@alepha/ui";
import { currentProjectAtom } from "@lore/core/web";
import { useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { X } from "lucide-react";

import { tagTone } from "../../shared/areaColor.ts";

export interface QuestViewRailTagProps {
  tag: string;
  /**
   * Removes the tag. Omitted for a member who may not update the quest: the
   * chip then has no "x".
   */
  onRemove?: () => void;
  /**
   * A removal is in flight: every chip's "x" waits.
   */
  removing?: boolean;
  /**
   * The chip gives up width, and its label ends in an ellipsis: on the line
   * that keeps to one row, whose card shows the whole name.
   */
  shrink?: boolean;
  /**
   * The chip is in the card. Where nothing hovers, its "x" stands beside the
   * name: the card is where a phone reads the tags, and an unseen one over the
   * whole chip would remove the tag somebody only touched.
   */
  listed?: boolean;
}

/**
 * One tag of the quest rail, on its line or in its card: the chip in the
 * project's colour for the tag, with an "x" over it that removes it.
 */
const QuestViewRailTag = (props: QuestViewRailTagProps) => {
  const { tr } = useI18n();
  const [project] = useStore(currentProjectAtom);
  return (
    // The project's tag colour, the same chip the board renders. It used to
    // be a plain outline here and a tinted span there, so the colour the
    // owner picked was visible on one surface only (#1638).
    <Badge
      variant="tint"
      tone={tagTone(project?.tagColors?.[props.tag])}
      className={cn("group/tag relative", props.shrink && "max-w-full min-w-0")}
      data-testid="quest-rail-tag"
    >
      {props.shrink ? <span className="truncate">{props.tag}</span> : props.tag}
      {props.onRemove && (
        // Over the chip's own text, never beside it: shown on hover or
        // focus, it changes no width and no wrapping.
        <button
          type="button"
          aria-label={tr("quest.rail.tags.remove", { args: [props.tag] })}
          disabled={props.removing}
          onClick={props.onRemove}
          className={cn(
            "bg-card/90 text-foreground absolute inset-0 flex items-center justify-center rounded-[inherit] opacity-0 transition-opacity group-hover/tag:opacity-100 focus-visible:opacity-100 disabled:cursor-wait",
            props.listed &&
              "[@media(hover:none)]:static [@media(hover:none)]:-me-1.5 [@media(hover:none)]:bg-transparent [@media(hover:none)]:p-1 [@media(hover:none)]:opacity-100",
          )}
          data-testid="quest-rail-tag-remove"
        >
          <X className="size-3" />
        </button>
      )}
    </Badge>
  );
};

export default QuestViewRailTag;
