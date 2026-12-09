/**
 * Which Lore instance a caller talks to, when nothing else may be read
 * (#Q4777): the first non-empty candidate, without its trailing slash, else
 * {@link DEFAULT_LORE_URL}.
 *
 * Pure on purpose: `LoreApiClient` runs in a Worker and the Playwright
 * reporter and persona sign-in run inside a test runner, so none of them may
 * read a file. Each passes its own option, then `LORE_URL`. The `lore`
 * binary adds `.alepha/lore.json` and the last `lore login` before calling
 * it, in `LoreClientService`.
 *
 * An empty or blank candidate counts as absent: `LORE_URL=` in a `.env` file
 * or a CI environment is present and empty, and must not resolve to an empty
 * origin that sends every request nowhere.
 */
export const resolveLoreUrl = (
  ...candidates: Array<string | null | undefined>
): string => {
  for (const candidate of candidates) {
    const url = normalizeLoreUrl(candidate);
    if (url) {
      return url;
    }
  }
  return DEFAULT_LORE_URL;
};

/**
 * The instance a caller talks to when nothing names one: Lore's public
 * instance (epic #E197, reversing #E195's "no default instance").
 */
export const DEFAULT_LORE_URL = "https://lore.alepha.app";

/**
 * A candidate origin, trimmed and without its trailing slash; `undefined`
 * when it is empty. A bare host (`lore.example.com`) gets `https://`, so
 * `lore login lore.example.com` and `LORE_URL=lore.example.com` work as
 * typed.
 */
export const normalizeLoreUrl = (
  candidate: string | null | undefined,
): string | undefined => {
  const value = String(candidate ?? "").trim();
  if (!value) {
    return undefined;
  }
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(value)
    ? value
    : `https://${value}`;
  return withScheme.replace(/\/+$/, "");
};
