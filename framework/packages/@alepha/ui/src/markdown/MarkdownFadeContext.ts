import { createContext } from "react";

import type { MarkdownFade } from "./MarkdownFade.ts";

/**
 * Context exemption: the `MarkdownView` is drawn by the app's own renderer,
 * which has no reason to know that its text is still being written.
 *
 * Set around a text being written: every `MarkdownView` in it fades its new
 * words in. Absent, a text shows at once.
 */
export const MarkdownFadeContext = createContext<MarkdownFade | undefined>(
  undefined,
);
