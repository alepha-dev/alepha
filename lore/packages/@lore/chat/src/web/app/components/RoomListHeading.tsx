import { Button } from "@alepha/ui";
import { Plus } from "lucide-react";

export interface RoomListHeadingProps {
  label: string;
  /**
   * What the `+` makes, and what it does. No `+` without both.
   */
  createLabel?: string;
  onCreate?: () => void;
  testId: string;
}

/**
 * The heading of a section of Chat's list, Rooms and Direct messages alike,
 * in the sidebar and on a phone (#Q6115). A gap under it, so its + never
 * touches the first row's fill (#Q5911).
 */
const RoomListHeading = (props: RoomListHeadingProps) => (
  <div className="mb-1 flex h-7 items-center justify-between px-2 max-md:h-10">
    <h2 className="text-muted-foreground text-xs font-medium max-md:text-sm">
      {props.label}
    </h2>
    {props.onCreate && (
      <Button
        variant="minimal"
        size="icon-sm"
        aria-label={props.createLabel}
        data-testid={props.testId}
        onClick={props.onCreate}
        className="max-md:-me-2 max-md:size-10"
      >
        <Plus className="size-3.5 max-md:size-5" />
      </Button>
    )}
  </div>
);

export default RoomListHeading;
