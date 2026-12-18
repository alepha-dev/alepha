/**
 * The soft hues a persona avatar and scenario actor badge are drawn in,
 * picked from the persona's name so a persona keeps its colour on every
 * screen (#Q5270).
 */
export const AVATAR_HUES = [
  "bg-amber-500/20 text-amber-800 dark:text-amber-300",
  "bg-pink-500/20 text-pink-800 dark:text-pink-300",
  "bg-sky-500/20 text-sky-800 dark:text-sky-300",
  "bg-violet-500/20 text-violet-800 dark:text-violet-300",
  "bg-emerald-500/20 text-emerald-800 dark:text-emerald-300",
  "bg-orange-500/20 text-orange-800 dark:text-orange-300",
] as const;

export const personaHueOf = (name: string): string => {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return AVATAR_HUES[hash % AVATAR_HUES.length];
};
