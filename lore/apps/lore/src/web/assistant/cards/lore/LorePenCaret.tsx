/**
 * Where the pen writes, inside the text: `LorePen` follows it.
 */
const LorePenCaret = () => (
  <span
    data-caret
    aria-hidden="true"
    className="inline-block h-[1em] w-0 align-baseline"
  />
);

export default LorePenCaret;
