import {
  Activity,
  Bot,
  Bug,
  CircleDashed,
  CircleDollarSign,
  CirclePause,
  DatabaseBackup,
  Eye,
  Flag,
  Flame,
  Gauge,
  Grid3x3,
  HeartPulse,
  Inbox,
  Layers,
  type LucideIcon,
  Rocket,
  Server,
  TriangleAlert,
  UserCheck,
  Users,
} from "lucide-react";

/**
 * The catalogue names its icon the way the mockup does — a lucide id such as
 * `grid-3x3` — because the metric registry has to stay importable by the
 * server, where a React component means nothing.
 *
 * This is the browser half of that: id to component. A metric whose icon this
 * build does not know renders a dashed circle rather than nothing, so a card
 * added by a newer deploy still has a shape.
 *
 * Explicit rather than dynamic: `lucide-react` exports several hundred icons
 * and a lookup by string would defeat tree-shaking, putting all of them in
 * the bundle for the sake of four.
 */
const ICONS: Record<string, LucideIcon> = {
  activity: Activity,
  bot: Bot,
  bug: Bug,
  "circle-dollar-sign": CircleDollarSign,
  "circle-pause": CirclePause,
  "database-backup": DatabaseBackup,
  eye: Eye,
  flag: Flag,
  flame: Flame,
  gauge: Gauge,
  "grid-3x3": Grid3x3,
  "heart-pulse": HeartPulse,
  inbox: Inbox,
  layers: Layers,
  rocket: Rocket,
  server: Server,
  "triangle-alert": TriangleAlert,
  "user-check": UserCheck,
  users: Users,
};

export const dashboardMetricIcon = (name: string): LucideIcon =>
  ICONS[name] ?? CircleDashed;
