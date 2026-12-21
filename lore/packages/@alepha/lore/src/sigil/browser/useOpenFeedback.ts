import { useAlepha } from "alepha/react";

import {
  type OpenSigilFeedbackOptions,
  openSigilFeedback,
} from "./components/SigilFeedbackButton.tsx";
import { SigilBrowserProvider } from "./SigilBrowserProvider.ts";
import { sigilPageTitle } from "./sigilPageTitle.ts";
import { useFeedbackUrl } from "./useFeedbackUrl.ts";

/**
 * Open the feedback form from the host app's own control, or `undefined` when
 * the sink offers no feedback URL (see {@link useFeedbackUrl}).
 *
 * The form opens in the same popup the floating button uses, with the page
 * context, the feedback trail when the sigil module is registered, and an
 * optional `text` that pre-fills the message. Nothing is sent until the
 * reporter submits the form.
 *
 * ```tsx
 * const openFeedback = useOpenFeedback();
 * return openFeedback ? (
 *   <button onClick={() => openFeedback({ text: selection })}>Feedback</button>
 * ) : null;
 * ```
 *
 * Call the returned function from a click handler: a popup opened outside a
 * user gesture is blocked by the browser.
 */
export const useOpenFeedback = ():
  | ((options?: Pick<OpenSigilFeedbackOptions, "text">) => void)
  | undefined => {
  const feedbackUrl = useFeedbackUrl();
  const alepha = useAlepha();
  if (!feedbackUrl) return undefined;
  const sigil = alepha.has(SigilBrowserProvider)
    ? alepha.inject(SigilBrowserProvider)
    : undefined;
  return (options = {}) =>
    openSigilFeedback(feedbackUrl, {
      text: options.text,
      trail: sigil ? () => sigil.trail.snapshot() : undefined,
      title: sigilPageTitle(alepha),
    });
};
