/**
 * How long the card takes to close.
 */
export const AI_CHAT_CLOSE_MS = 180;

/**
 * How long the conversation takes to grow to full screen, or back.
 */
export const AI_CHAT_MORPH_MS = 240;

/**
 * How long the composer of a new conversation takes to reach the bottom.
 */
export const AI_CHAT_COMPOSER_MS = 320;

/**
 * False where the reader asked for less motion, or the browser cannot
 * animate an element: everything then happens at once.
 */
const canAnimate = (element: HTMLElement): boolean =>
  typeof element.animate === "function" &&
  !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/**
 * Closes the floating card the plain way: it fades out as it settles a few
 * pixels down and shrinks a little, in place. `undefined` where it cannot
 * animate, and the card goes at once.
 */
export const animateAiChatClose = (
  card: HTMLElement,
): Animation | undefined => {
  if (!canAnimate(card)) return undefined;
  // Closed while it still grows back from full screen: the growth ends
  // first, so the fade starts from the card's own box, not mid-morph.
  for (const animation of card.getAnimations?.() ?? []) {
    if (!("animationName" in animation)) animation.finish();
  }
  // A drag put the card where it is with an inline transform: it closes
  // from there.
  const at = card.style.transform ? `${card.style.transform} ` : "";
  return card.animate(
    [
      { transform: `${at}translateY(0) scale(1)`, opacity: 1 },
      { transform: `${at}translateY(8px) scale(0.97)`, opacity: 0 },
    ],
    {
      duration: AI_CHAT_CLOSE_MS,
      easing: "cubic-bezier(0.4, 0, 1, 1)",
      fill: "forwards",
    },
  );
};

/**
 * Glides the composer, just drawn at the bottom of the thread, from where it
 * sat in the middle of a new conversation: `fromTop` is the top it had there.
 * Nothing where it cannot animate.
 */
export const animateAiChatComposer = (
  composer: HTMLElement,
  fromTop: number,
): Animation | undefined => {
  if (!canAnimate(composer)) return undefined;
  const dy = fromTop - composer.getBoundingClientRect().top;
  if (Math.abs(dy) < 1) return undefined;
  return composer.animate(
    [{ transform: `translateY(${dy}px)` }, { transform: "none" }],
    {
      duration: AI_CHAT_COMPOSER_MS,
      easing: "cubic-bezier(0.2, 0, 0, 1)",
      // Held at its start until the first frame, never flashed at the bottom.
      fill: "backwards",
    },
  );
};

/**
 * Grows (or shrinks) `element`, just drawn where it belongs, from the box
 * the conversation had before: the floating card's on the way to full
 * screen, the dialog's on the way back. One transform from the old box to
 * none, from the top left corner, so the panel reads as one surface that
 * changed size rather than one that vanished and another that appeared.
 * Nothing where it cannot animate.
 */
export const animateAiChatMorph = (
  element: HTMLElement,
  from: DOMRect,
): Animation | undefined => {
  if (!canAnimate(element)) return undefined;
  // The surface's own entrance (the dialog's zoom) would fight this one,
  // and skews the box measured below.
  for (const animation of element.getAnimations?.() ?? []) {
    if (animation !== undefined && "animationName" in animation) {
      animation.cancel();
    }
  }
  const to = element.getBoundingClientRect();
  if (!to.width || !to.height || !from.width || !from.height) return undefined;
  const at = element.style.transform ? `${element.style.transform} ` : "";
  const dx = from.left - to.left;
  const dy = from.top - to.top;
  const sx = from.width / to.width;
  const sy = from.height / to.height;
  return element.animate(
    [
      {
        transform: `${at}translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`,
        transformOrigin: "0 0",
      },
      { transform: at.trim() || "none", transformOrigin: "0 0" },
    ],
    { duration: AI_CHAT_MORPH_MS, easing: "cubic-bezier(0.2, 0, 0, 1)" },
  );
};
