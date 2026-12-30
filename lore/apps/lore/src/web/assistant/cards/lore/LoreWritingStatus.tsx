import { useAssistantToolLabel } from "../../useAssistantToolLabel.ts";

export interface LoreWritingStatusProps {
  tool: string;
}

/**
 * Stands for the "Thinking…" line under a conversation while a card shows
 * what the agent writes: said to a screen reader only, which the pen tells
 * nothing.
 */
const LoreWritingStatus = (props: LoreWritingStatusProps) => {
  const toolLabel = useAssistantToolLabel();
  return (
    <span
      data-testid="lore-writing-status"
      className="sr-only"
      aria-live="polite"
    >
      {toolLabel(props.tool, "running") ?? props.tool}
    </span>
  );
};

export default LoreWritingStatus;
