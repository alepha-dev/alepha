import { useI18n } from "alepha/react/i18n";

export interface RecommendedTagProps {
  /**
   * For an option whose accessible description names the tag.
   */
  id?: string;
  "data-testid"?: string;
}

/**
 * The tag on the option a bot recommends (#Q6838), the same wherever a
 * member picks among options: a bot's card, an agent's question, an epic's
 * review.
 */
const RecommendedTag = (props: RecommendedTagProps) => {
  const { tr } = useI18n();
  return (
    <span
      id={props.id}
      data-testid={props["data-testid"]}
      className="bg-success/15 text-success-text inline-block shrink-0 rounded px-1.5 text-[10px] leading-4 font-medium"
    >
      {tr("common.recommended")}
    </span>
  );
};

export default RecommendedTag;
