/**
 * Builds the canonical string that identifies "the same error".
 *
 * Exported rather than reimplemented on each side: the app aggregates by
 * fingerprint before sending, the sink groups by it, and the sink's own
 * forwarder sends it onward. Three implementations of one rule would drift, and
 * the drift shows up as duplicate groups that nobody can merge afterwards.
 *
 * Returns the string, not the hash. Every consumer already has a hasher it
 * trusts (`CryptoProvider`, `node:crypto`, WebCrypto), and keeping this pure
 * means it can be tested without one — and used in the browser, which has no
 * synchronous SHA-256.
 *
 * **No app identifier goes in.** Scoping is carried by the ingest key: two apps
 * sending the same crash are two groups because they are two apps, not because
 * their fingerprints differ. That also makes a fingerprint portable — the same
 * error keeps its identity when an app moves between sinks.
 *
 * **A failed `$client` action is fingerprinted on its name** (`action`, #Q4404),
 * not on its stack: the stack of an HTTP error is the client's own code, the
 * same for every action, so every 5xx a page met used to land in one group.
 *
 * **Shared framework helper throw sites** (such as `SCHEMA_VALIDATION` thrown
 * from `SchemaValidator.validate` / `CodecManager`, #Q5497) share an identical
 * top frame across every route after chunk-hash normalization. When a stable
 * server `source` (route pattern, `job:<name>`, or `log:<module> <route>`) is
 * supplied, it is included so unrelated routes stay in separate groups while
 * the same route keeps one fingerprint across deploys.
 */
export const sigilFingerprintSource = (
  name: string,
  stack: string,
  action?: string,
  source?: string,
): string => {
  if (action) {
    return `${name}:action:${action}`;
  }
  const frame = normalizeFrame(throwSiteFrame(stack));
  if (source && isSharedHelperThrow(name, frame)) {
    return `${name}:${frame}@${source}`;
  }
  return `${name}:${frame}`;
};

/**
 * Throw sites inside shared schema/codec helpers where unrelated routes share
 * the exact same first stack frame after chunk-hash normalization (#Q5497).
 */
const SHARED_HELPER_FRAME =
  /\bat\s+(?:async\s+)?(?:(?:SchemaValidator|CodecManager|ServerRouterProvider)\.)?(?:validate|validateRequest|validateResponse|decode|encode)\s+\(/;

const isSharedHelperThrow = (name: string, frame: string): boolean =>
  name === "SCHEMA_VALIDATION" || SHARED_HELPER_FRAME.test(frame);

/**
 * The frame the error was thrown from: the first `at …` line, or failing that
 * the first non-empty one.
 *
 * A stack without `at` frames still has to fingerprint to something stable —
 * an empty string would collapse every such error into one group.
 */
const throwSiteFrame = (stack: string): string => {
  const lines = stack.split("\n");
  return (
    lines.find((l) => /^\s*at\s/.test(l)) ??
    lines.find((l) => l.trim() !== "") ??
    ""
  );
};

/**
 * Strips the volatile parts of a stack frame so the fingerprint survives a
 * deploy.
 *
 * Bundlers emit content-hashed filenames (`entry.iHryQ0pA.js`) and the exact
 * `:line:col` moves whenever the bundle is rebuilt. Without this, every deploy
 * turns one long-standing bug into a brand-new group and the history of that
 * bug is lost each time it is *not* fixed.
 *
 * - `name.<hash>.ext` → `name.ext` (hash = 6+ alphanumerics between dots)
 * - `server/<runtime>/<hash>.js` → `server/<runtime>/[hash].js`: the server
 *   build (`alepha build`, runtime `node`, `bun` or `workerd`) names its
 *   chunks with the hash alone (`server/bun/DpHV9kO-.js`), so the rule above
 *   never saw them and every deploy started a new group (#Q5331). Only inside
 *   that build directory: a hash-only name looks like any short file name
 *   (`helpers.js`), which must keep its identity everywhere else. The cost:
 *   two chunks throwing the same error from functions of one name (every
 *   action's `handler`) now share a group; a group split at every deploy
 *   cost more.
 * - trailing `:line:col` or `:line` removed
 */
const normalizeFrame = (frame: string): string =>
  frame
    .trim()
    .replace(/\.[A-Za-z0-9_-]{6,}\.(m?js|css)\b/g, ".$1")
    .replace(
      /\b(server\/(?:node|bun|workerd)\/)[A-Za-z0-9_-]{6,12}\.(m?js)\b/g,
      "$1[hash].$2",
    )
    .replace(/:\d+(?::\d+)?(?=\)?$)/g, "");
