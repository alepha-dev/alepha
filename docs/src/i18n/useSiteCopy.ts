import { type SiteCopy, siteCopy } from "./siteCopy.ts";

export interface SiteCopyContext {
  copy: SiteCopy;
}

/**
 * The site's copy. The site is English only, so this is one catalog; the
 * hook stays so components read their strings one way.
 */
export const useSiteCopy = (): SiteCopyContext => ({ copy: siteCopy });
