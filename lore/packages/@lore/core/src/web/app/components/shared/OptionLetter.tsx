export interface OptionLetterProps {
  /**
   * The option's place, from 0: `A`, `B`, `C`.
   */
  index: number;
}

/**
 * The letter an option is called by, in a small square (#Q6838). Decoration:
 * a screen reader hears the option's label.
 */
const OptionLetter = (props: OptionLetterProps) => (
  <span
    aria-hidden
    className="text-muted-foreground bg-card grid size-5 shrink-0 place-items-center rounded border text-[11px] leading-none font-medium"
  >
    {String.fromCharCode(65 + props.index)}
  </span>
);

export default OptionLetter;
