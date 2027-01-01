export interface AgentSessionListItem {
  id: string;
  title?: string;
  updatedAt: string;
  agent: string;
  status: "running" | "paused" | "idle";
  warm: boolean;
  pinned?: boolean;
  pinnedAt?: string;
  /**
   * Where the member put it among their pinned sessions (#Q6599); absent on
   * one they never placed.
   */
  pinPosition?: number;
  jobStatus?: string;
  lastEventAt?: string;
  idleSeconds?: number;
  prompt?: string;
  hostJobId?: string;
}

export type SessionGroupDot = "waiting" | "running";

export interface AgentSessionGroup {
  key: string;
  /**
   * Built-in group kinds (`pinned`, `today`, `yesterday`, `older`) use an i18n
   * key; the five rolling day groups (`day-YYYY-MM-DD`) carry a locale-formatted
   * label directly (`Dec 16`).
   */
  kind: "pinned" | "today" | "yesterday" | "day" | "older";
  label?: string;
  items: AgentSessionListItem[];
  dot?: SessionGroupDot;
}

const DAY_MS = 24 * 60 * 60 * 1000;

const localMidnight = (date: Date): Date =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate());

const localDayKey = (date: Date): string => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `day-${year}-${month}-${day}`;
};

const computeGroupDot = (
  items: AgentSessionListItem[],
): SessionGroupDot | undefined => {
  if (items.some((it) => it.status === "paused")) return "waiting";
  if (items.some((it) => it.status === "running")) return "running";
  return undefined;
};

/**
 * Groups an agent's sessions for `AgentsSidebar` (#Q5590) in exact order:
 * Pinned, Today, Yesterday, five local calendar day groups before Yesterday,
 * and Older. Empty groups are omitted, except Older when `hasMore` signals
 * unloaded history past the first 50.
 *
 * A pinned session appears only under Pinned, never duplicated in its day
 * group. The ones the member never placed come first, newest `pinnedAt` on
 * top, then the others in the order they were given (#Q6599).
 */
export const groupAgentSessions = (
  items: AgentSessionListItem[],
  options: {
    now?: Date;
    locale?: string;
    hasMore?: boolean;
    includeEmptyPinned?: boolean;
  } = {},
): AgentSessionGroup[] => {
  const now = options.now ?? new Date();
  const todayStart = localMidnight(now);
  const formatter = new Intl.DateTimeFormat(options.locale, {
    month: "short",
    day: "numeric",
  });

  const pinned: AgentSessionListItem[] = [];
  const today: AgentSessionListItem[] = [];
  const yesterday: AgentSessionListItem[] = [];
  const dayBuckets = new Map<
    string,
    { dayDiff: number; date: Date; items: AgentSessionListItem[] }
  >();
  const older: AgentSessionListItem[] = [];

  for (const item of items) {
    if (item.pinned) {
      pinned.push(item);
      continue;
    }
    const updated = new Date(item.updatedAt);
    const itemMidnight = localMidnight(updated);
    // Round to absorb DST 23h/25h transitions when counting local calendar days.
    const dayDiff = Math.round(
      (todayStart.getTime() - itemMidnight.getTime()) / DAY_MS,
    );

    if (dayDiff <= 0) {
      today.push(item);
    } else if (dayDiff === 1) {
      yesterday.push(item);
    } else if (dayDiff <= 6) {
      const key = localDayKey(itemMidnight);
      let bucket = dayBuckets.get(key);
      if (!bucket) {
        bucket = { dayDiff, date: itemMidnight, items: [] };
        dayBuckets.set(key, bucket);
      }
      bucket.items.push(item);
    } else {
      older.push(item);
    }
  }

  pinned.sort(
    (a, b) =>
      (a.pinPosition ?? -1) - (b.pinPosition ?? -1) ||
      (b.pinnedAt ?? b.updatedAt).localeCompare(a.pinnedAt ?? a.updatedAt),
  );
  const byUpdatedDesc = (a: AgentSessionListItem, b: AgentSessionListItem) =>
    b.updatedAt.localeCompare(a.updatedAt);
  today.sort(byUpdatedDesc);
  yesterday.sort(byUpdatedDesc);
  older.sort(byUpdatedDesc);

  const groups: AgentSessionGroup[] = [];
  if (pinned.length > 0 || options.includeEmptyPinned) {
    groups.push({
      key: "pinned",
      kind: "pinned",
      items: pinned,
      dot: computeGroupDot(pinned),
    });
  }
  if (today.length > 0) {
    groups.push({
      key: "today",
      kind: "today",
      items: today,
      dot: computeGroupDot(today),
    });
  }
  if (yesterday.length > 0) {
    groups.push({
      key: "yesterday",
      kind: "yesterday",
      items: yesterday,
      dot: computeGroupDot(yesterday),
    });
  }

  const orderedDays = [...dayBuckets.entries()].sort(
    ([, a], [, b]) => a.dayDiff - b.dayDiff,
  );
  for (const [key, bucket] of orderedDays) {
    bucket.items.sort(byUpdatedDesc);
    groups.push({
      key,
      kind: "day",
      label: formatter.format(bucket.date),
      items: bucket.items,
      dot: computeGroupDot(bucket.items),
    });
  }

  if (older.length > 0 || options.hasMore) {
    groups.push({
      key: "older",
      kind: "older",
      items: older,
      dot: computeGroupDot(older),
    });
  }

  return groups;
};

const OPEN_STATE_KEY = "lore:agents:session-groups-open";
const OPEN_STATE_MEMORY = new Map<string, boolean>();

export const defaultSessionGroupOpen = (key: string): boolean =>
  key === "pinned" || key === "today";

/**
 * The open state where one group is unfolded and every other is folded
 * (#Q6855).
 */
export const onlySessionGroupOpen = (key: string): Record<string, boolean> => ({
  pinned: false,
  today: false,
  [key]: true,
});

export const readSessionGroupOpenState = (): Record<string, boolean> => {
  const out: Record<string, boolean> = Object.fromEntries(OPEN_STATE_MEMORY);
  try {
    if (typeof sessionStorage !== "undefined") {
      const raw = sessionStorage.getItem(OPEN_STATE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        for (const [k, v] of Object.entries(parsed)) {
          if (typeof v === "boolean") out[k] = v;
        }
      }
    }
  } catch {
    // Fall back to in-memory map.
  }
  return out;
};

export const writeSessionGroupOpenState = (
  state: Record<string, boolean>,
): void => {
  OPEN_STATE_MEMORY.clear();
  for (const [k, v] of Object.entries(state)) {
    OPEN_STATE_MEMORY.set(k, v);
  }
  try {
    if (typeof sessionStorage !== "undefined") {
      sessionStorage.setItem(OPEN_STATE_KEY, JSON.stringify(state));
    }
  } catch {
    // Ignore storage errors.
  }
};

export const clearSessionGroupOpenState = (): void => {
  OPEN_STATE_MEMORY.clear();
  try {
    if (typeof sessionStorage !== "undefined") {
      sessionStorage.removeItem(OPEN_STATE_KEY);
    }
  } catch {
    // Ignore storage errors.
  }
};
