import { cn, PopoverContent } from "@alepha/ui";
import type { ComponentProps } from "react";

export type ProjectStatusBarPopoverProps = Omit<
  ComponentProps<typeof PopoverContent>,
  "side" | "sideOffset" | "arrow"
>;

/**
 * The card every status bar segment opens above the bar (#Q6856): a ring and
 * a shadow stronger than a popover's own, since it opens over a page of cards
 * of the same colour and its edge was lost among them. Here rather than on
 * each segment, so all of them read the same.
 */
const ProjectStatusBarPopover = (props: ProjectStatusBarPopoverProps) => {
  const { className, ...rest } = props;
  return (
    <PopoverContent
      {...rest}
      side="top"
      sideOffset={8}
      arrow
      className={cn(
        "ring-foreground/20 dark:ring-foreground/25 p-0 shadow-xl dark:shadow-[rgb(0_0_0/calc(0.6*var(--shadow-scale,1)))]",
        className,
      )}
    />
  );
};

export default ProjectStatusBarPopover;
