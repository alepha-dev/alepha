import { cn } from "@alepha/ui";

export interface LiveRingProps {
  className?: string;
}

/**
 * The mark of something that runs now, as the command card's.
 */
const LiveRing = (props: LiveRingProps) => (
  <span
    aria-hidden="true"
    className={cn(
      "border-primary size-2.5 shrink-0 animate-pulse rounded-full border-2 motion-reduce:animate-none",
      props.className,
    )}
  />
);

export default LiveRing;
