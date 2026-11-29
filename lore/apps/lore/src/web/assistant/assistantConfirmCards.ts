import type { AiChatConfirmCardProps } from "@alepha/ui/ai";
import { type ComponentType, createElement } from "react";

import AssistantWriteCard, {
  type AssistantWriteTool,
} from "./AssistantWriteCard.tsx";

/**
 * The writes that wait on Lore's own card (#Q3210). Since #Q4611 the
 * reversible writes in the project run at once, and a delete, a publish
 * or a prompt's run waits on `AiChat`'s generic card.
 */
const WRITE_TOOLS: AssistantWriteTool[] = ["feedback_submit"];

/**
 * Lore's confirmation card per write tool, by tool name: `AiChat`'s
 * `confirmCards`. A tool with no card here would get the generic field list.
 */
export const assistantConfirmCards: Record<
  string,
  ComponentType<AiChatConfirmCardProps>
> = Object.fromEntries(
  WRITE_TOOLS.map((tool) => [
    tool,
    (props: AiChatConfirmCardProps) =>
      createElement(AssistantWriteCard, { ...props, tool }),
  ]),
);
