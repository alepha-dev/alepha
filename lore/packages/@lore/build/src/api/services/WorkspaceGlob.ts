/**
 * Matches a folder against a workspace glob of a `package.json` (`apps/*`,
 * `packages/**`, `tools/*-kit`), segment by segment.
 *
 * No regular expression on purpose: the glob comes from a repository, and one
 * with many stars would take a regular expression for ever.
 */
export class WorkspaceGlob {
  public static matches(glob: string, folder: string): boolean {
    const segments = folder.split("/");
    // The positions in `folder` the glob read so far can end at.
    let ends = new Set([0]);
    for (const part of glob.split("/")) {
      const next = new Set<number>();
      if (part === "**") {
        for (let at = Math.min(...ends); at <= segments.length; at++) {
          next.add(at);
        }
      } else {
        for (const at of ends) {
          const segment = segments[at];
          if (
            segment !== undefined &&
            WorkspaceGlob.matchesPart(part, segment)
          ) {
            next.add(at + 1);
          }
        }
      }
      if (next.size === 0) return false;
      ends = next;
    }
    return ends.has(segments.length);
  }

  /**
   * One segment: what stands between its stars, in order.
   */
  protected static matchesPart(part: string, segment: string): boolean {
    const [first = "", ...rest] = part.split("*");
    const last = rest.pop();
    if (last === undefined) return first === segment;
    if (!segment.startsWith(first)) return false;
    let at = first.length;
    for (const piece of rest) {
      const found = segment.indexOf(piece, at);
      if (found < 0) return false;
      at = found + piece.length;
    }
    return segment.length - last.length >= at && segment.endsWith(last);
  }
}
