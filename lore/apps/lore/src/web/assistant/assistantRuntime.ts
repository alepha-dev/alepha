import type { AiChatItem, AiChatPanelProps } from "@alepha/ui/ai";
import type { AssistantSessionResource } from "@lore/chat/schemas";
import { type ReactNode, useSyncExternalStore } from "react";

import type { AssistantAgent } from "./useAssistantAgents.ts";
import type { UseAssistantChat } from "./useAssistantChat.ts";

/**
 * Shared runtime snapshot published by the layout-root `AssistantPanel` so
 * `AiChatFloat`, `AgentsPage`, and `AgentsSidebar` all read and drive the exact
 * same conversation without duplicating state (#Q5579).
 */
export interface AssistantRuntimeSnapshot {
  project: {
    id: number;
    slug: string;
    title: string;
  };
  available: boolean;
  /**
   * Whether Lore and the project's own bots are listed, an engine answering
   * or not (#Q6607).
   */
  chatAllowed: boolean;
  /**
   * Whether the floating card can open: it takes an engine.
   */
  floatAvailable: boolean;
  jobsAllowed: boolean;
  agents: AssistantAgent[];
  /**
   * The job-mode built-ins the caller may pick (#E240), `Job` first.
   */
  jobAgents?: AssistantAgent[];
  /**
   * The bot of the open session, else the one a new session is with.
   */
  selectedAgent?: AssistantAgent;
  /**
   * The bot a new session is with, `undefined` for Lore: opening another
   * bot's session leaves it (#Q5958).
   */
  newAgent?: AssistantAgent;
  selectAgent: (agentId: string | undefined) => void;
  /**
   * Goes back to {@link newAgent} once no session is open.
   */
  releaseAgent?: () => void;
  /**
   * Syncs the selected agent from a directly loaded conversation (`"lore"`,
   * a job-mode bot's handle, or bot UUID) without wiping the conversation in
   * `useAssistantChat`, and without changing the bot New is set to.
   */
  syncAgentForConversation: (agentKey: string | undefined) => void;
  chat: UseAssistantChat;
  session?: AssistantSessionResource;
  effectiveSource: "write" | "read" | "none";
  restarting: boolean;
  inspectorOpen: boolean;
  setInspectorOpen: (open: boolean) => void;
  toggleInspector: () => void;
  focusedStepId?: string;
  focusStep: (stepId: string) => void;
  panelKey: number;
  title: string;
  conversationTitle?: string;
  panelProps: Omit<
    AiChatPanelProps,
    | "emptyHero"
    | "emptyComposer"
    | "emptyFooter"
    | "suggestions"
    | "maximized"
    | "hideHeader"
    | "focusedStepId"
    | "renderMessageActions"
  >;
  /**
   * What a new session opens on in Agents mode: above the message box, and
   * under it.
   */
  expandedEmptyHero: ReactNode;
  expandedEmptyFooter?: ReactNode;
  renderMessageActions: (item: AiChatItem) => ReactNode;
  /**
   * Quotes a passage of a reply into the composer (#Q5755).
   */
  onQuote: (text: string) => void;
  onRestartWarmSession: () => void;
  onNewSession: () => void;
  /**
   * Opens a conversation. `agentKey` is the bot its row in a list names: the
   * panel follows it as the conversation shows, without waiting for the
   * route's loader (#Q6625).
   */
  onOpenConversation: (id: string, agentKey?: string) => void;
  /**
   * The conversation id last requested through `onOpenConversation` (e.g. a
   * sidebar click), so `/sessions/new`'s turn-1 redirect ignores conversations
   * opened explicitly while their `router.push` is still in flight (#Q5667).
   */
  lastOpenedConversationId?: string;
}

let currentSnapshot: AssistantRuntimeSnapshot | undefined;
const listeners = new Set<() => void>();

export const publishAssistantRuntime = (
  snapshot: AssistantRuntimeSnapshot | undefined,
): void => {
  currentSnapshot = snapshot;
  for (const listener of listeners) {
    listener();
  }
};

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/**
 * The snapshot as it stands, outside a component.
 */
export const readAssistantRuntime = (): AssistantRuntimeSnapshot | undefined =>
  currentSnapshot;

const getServerSnapshot = (): AssistantRuntimeSnapshot | undefined => undefined;

export const useAssistantRuntime = (): AssistantRuntimeSnapshot | undefined =>
  useSyncExternalStore(subscribe, readAssistantRuntime, getServerSnapshot);
