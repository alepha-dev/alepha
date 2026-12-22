/**
 * Characters, not tokens: `project_context`'s actual budget
 * (`pinnedContentAtom.maxChars`, `PinnedFolioFolder.ts`) caps the SUM of
 * every pinned, non-protected folio's `content.length` at this many.
 */
export const PINNED_CAP_CHARS = 8192;

/**
 * Abbreviate a character count as `1234` → `"1.2K"`, `8192` → `"8.2K"`.
 * Whole thousands drop the decimal (`5000` → `"5K"`).
 */
export const formatCount = (chars: number): string => {
  if (chars < 1000) return String(chars);
  const rounded = Math.round(chars / 100) / 10;
  return `${Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1)}K`;
};

/**
 * What the pinned folios take of the budget. A protected one takes nothing:
 * agents never receive it.
 */
export const pinnedChars = (
  folios: { pinned?: boolean; protected?: boolean; content?: string }[],
): number =>
  folios.reduce(
    (sum, folio) =>
      folio.pinned && !folio.protected
        ? sum + (folio.content?.length ?? 0)
        : sum,
    0,
  );
