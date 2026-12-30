import { cn } from "@alepha/ui";

export interface StackServiceBarsProps {
  services: Array<{ name: string; running: boolean }>;
}

/**
 * Past this many, the bars stop telling services apart and the count beside
 * them says it all.
 */
const MAX_BARS = 16;

/**
 * One bar per service, lit when it runs, then how many do: `7/7`.
 */
const StackServiceBars = (props: StackServiceBarsProps) => {
  const running = props.services.filter((it) => it.running).length;
  return (
    <span className="inline-flex items-center gap-2.5">
      <span className="inline-flex gap-0.75" aria-hidden>
        {props.services.slice(0, MAX_BARS).map((service) => (
          <span
            key={service.name}
            title={service.name}
            className={cn(
              "h-4.5 w-1.25 rounded-xs",
              service.running ? "bg-emerald-500" : "bg-amber-500/40",
            )}
          />
        ))}
      </span>
      <span className="text-muted-foreground tabular-nums">
        {running}/{props.services.length}
      </span>
    </span>
  );
};

export default StackServiceBars;
