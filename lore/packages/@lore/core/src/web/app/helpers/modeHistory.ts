const MEMORY = new Map<string, string>();
const KEY_PREFIX = "lore:mode-path:";

const storageKey = (projectSlug: string, modeKey: string) =>
  `${KEY_PREFIX}${projectSlug}:${modeKey}`;

/**
 * Record the last visited path (pathname + search) for a project and sidebar
 * mode, shared across the mode switch and the floating agent's Float button
 * (#Q5577, #Q5579, #Q5580).
 */
export const rememberModePath = (
  projectSlug: string,
  modeKey: string,
  path: string,
): void => {
  if (!projectSlug || !modeKey || !path.startsWith("/")) return;
  const key = storageKey(projectSlug, modeKey);
  MEMORY.set(key, path);
  try {
    if (typeof sessionStorage !== "undefined") {
      sessionStorage.setItem(key, path);
    }
  } catch {
    // Private browsing or quota errors fall back to in-memory storage.
  }
};

/**
 * Read the last remembered path for a project and sidebar mode, if any.
 */
export const lastModePath = (
  projectSlug: string,
  modeKey: string,
): string | undefined => {
  if (!projectSlug || !modeKey) return undefined;
  const key = storageKey(projectSlug, modeKey);
  try {
    if (typeof sessionStorage !== "undefined") {
      const stored = sessionStorage.getItem(key);
      if (stored && stored.startsWith("/")) {
        MEMORY.set(key, stored);
        return stored;
      }
    }
  } catch {
    // Fall back to in-memory storage below.
  }
  const cached = MEMORY.get(key);
  return cached && cached.startsWith("/") ? cached : undefined;
};

/**
 * Where entering a mode leads: the page it was left on, else `landing`. Always
 * `landing` for a mode that says so (#Q6855).
 */
export const modeEntryPath = (
  projectSlug: string,
  mode: { key: string; entersOnLanding?: boolean },
  landing: string,
): string =>
  mode.entersOnLanding
    ? landing
    : (lastModePath(projectSlug, mode.key) ?? landing);

/**
 * Whether a remembered path (`pathname` + optional `?search` / `#hash`) falls
 * under one of the currently-allowed route prefixes. Uses segment-boundary
 * matching (`prefix` or `prefix + "/"`) so a capability turned off while in
 * Settings never sends "Back to project" or the Settings cog to a 404.
 */
export const matchAllowedPath = (
  path: string,
  allowedPrefixes: readonly string[],
  exactOnly: readonly string[] = [],
): boolean => {
  const pathname = path.split(/[?#]/, 1)[0]?.replace(/\/+$/, "") || "/";
  for (const exact of exactOnly) {
    const normalized = exact.replace(/\/+$/, "") || "/";
    if (pathname === normalized) return true;
  }
  for (const prefix of allowedPrefixes) {
    const normalized = prefix.replace(/\/+$/, "") || "/";
    if (pathname === normalized || pathname.startsWith(`${normalized}/`)) {
      return true;
    }
  }
  return false;
};

/**
 * Reset the in-memory and sessionStorage mode path history (for specs).
 */
export const clearModeHistory = (): void => {
  MEMORY.clear();
  try {
    if (typeof sessionStorage !== "undefined") {
      const keys: string[] = [];
      for (let i = 0; i < sessionStorage.length; i++) {
        const key = sessionStorage.key(i);
        if (key?.startsWith(KEY_PREFIX)) keys.push(key);
      }
      for (const key of keys) {
        sessionStorage.removeItem(key);
      }
    }
  } catch {
    // Ignore storage errors in restricted environments.
  }
};
