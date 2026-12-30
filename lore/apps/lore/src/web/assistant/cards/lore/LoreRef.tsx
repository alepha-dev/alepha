import type { TraceLoreCard } from "@lore/core/schemas";
import { InlineTypedReferences } from "@lore/core/web";

export interface LoreRefProps {
  entity: TraceLoreCard["entity"];
  number: number | undefined;
  projectId: number;
  projectSlug: string;
  /**
   * An item of another project: its number only, since the same one here is
   * another item.
   */
  foreign?: boolean;
}

const LETTERS = { quest: "Q", folio: "F", epic: "E" } as const;

/**
 * The `#Q12` of a card, a link with the hover card other references have.
 */
const LoreRef = (props: LoreRefProps) => {
  if (props.number === undefined) return null;
  const text = `#${LETTERS[props.entity]}${props.number}`;
  return (
    <span className="shrink-0 font-mono text-xs">
      {props.foreign ? (
        <span data-testid="job-lore-ref">{text}</span>
      ) : (
        <InlineTypedReferences
          text={text}
          projectId={props.projectId}
          projectSlug={props.projectSlug}
          linkTestId="job-lore-ref"
          linkClassName="font-mono"
        />
      )}
    </span>
  );
};

export default LoreRef;
