const unreachable = new WeakSet<object>();

/**
 * The error a page's code that could not be loaded with no network becomes:
 * not a deploy replacing it, so the router shows its offline screen for the
 * page rather than reloading into the browser's own offline page.
 *
 * A `TypeError` saying "Failed to fetch", like the one `fetch` throws with no
 * network, so the bounded boot counts it as unreachable whatever the
 * browser's own wording of the import failure was (kept as `cause`).
 */
export const chunkUnreachableError = (cause: unknown): TypeError => {
  const error = new TypeError(
    "Failed to fetch the page's code: the network is unreachable",
    { cause },
  );
  unreachable.add(error);
  return error;
};

/**
 * Whether an error is one {@link chunkUnreachableError} made.
 */
export const isChunkUnreachable = (error: unknown): boolean =>
  typeof error === "object" && error !== null && unreachable.has(error);
