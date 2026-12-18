import { Badge } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";

/**
 * One replica of an app, as the machine reports it: serving (running and in
 * the proxy's pool) or not, and how often it restarted.
 */
export interface ReplicaHealth {
  index: number;
  healthy: boolean;
  restarts: number;
}

export interface ReplicaBadgesProps {
  replicas?: ReplicaHealth[];
}

/**
 * The replicas of an app running several: how many serve (`3/3 healthy`),
 * then one chip per replica. Nothing for an app running one.
 */
const ReplicaBadges = (props: ReplicaBadgesProps) => {
  const { tr } = useI18n();
  const replicas = props.replicas ?? [];
  if (replicas.length < 2) {
    return null;
  }
  const healthy = replicas.filter((r) => r.healthy).length;
  return (
    <span
      className="flex flex-wrap items-center gap-1"
      data-testid="replica-badges"
    >
      <span className="text-muted-foreground text-xs">
        {tr("machine.replicas.healthy", {
          args: [String(healthy), String(replicas.length)],
        })}
      </span>
      {replicas.map((r) => (
        <Badge
          key={r.index}
          variant="tint"
          tone={r.healthy ? "success" : "danger"}
          title={tr("machine.replicas.restarts", {
            args: [String(r.index), String(r.restarts)],
          })}
          data-testid={`replica-${r.index}`}
        >
          #{r.index}
        </Badge>
      ))}
    </span>
  );
};

export default ReplicaBadges;
