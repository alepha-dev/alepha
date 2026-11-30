import type { AiChatConfirmCardProps } from "@alepha/ui/ai";
import type { ComponentType } from "react";

import AssistantWriteCard from "./AssistantWriteCard.tsx";

/**
 * The card of every write that waits (#Q3210, #Q4631), `AiChat`'s
 * `confirmCard`: one card for every tool, titled from the call ("Deletes
 * epic 3", "Deploys app web to production") over the fields it sets. A
 * feedback keeps its own question, since it may go to another project.
 */
export const assistantConfirmCard: ComponentType<AiChatConfirmCardProps> =
  AssistantWriteCard;
