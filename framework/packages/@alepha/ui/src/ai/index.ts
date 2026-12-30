/**
 * The in-app assistant on the client: a chat in a drawer, docked beside
 * the page or floating over its corner, with streamed replies, history and a confirmation card per
 * mutation, the headless `useAiChat`, and `useAiContext` for a page to
 * declare what it shows. Talks to `alepha/api/ai`.
 *
 * @module alepha.ui.ai
 */

export * from "./AiChat.tsx";
export * from "./AiChatComposer.tsx";
export * from "./AiChatConfirmCard.tsx";
export * from "./AiChatConfirmFields.tsx";
export * from "./AiChatDock.tsx";
export * from "./AiChatDockSlot.tsx";
export * from "./AiChatEmpty.tsx";
export * from "./AiChatFloat.tsx";
export * from "./AiChatHeaderButton.tsx";
export * from "./AiChatHistory.tsx";
export * from "./AiChatLauncher.tsx";
export * from "./AiChatMessage.tsx";
export * from "./AiChatMessageActions.tsx";
export * from "./AiChatPanel.tsx";
export * from "./AiChatStreamedText.tsx";
export * from "./AiChatToolTrace.tsx";
export * from "./aiChatMessageFormSchema.ts";
export * from "./aiContextAtom.ts";
export * from "./AiFormRegistry.ts";
export * from "./StreamReveal.ts";
export * from "./useAiChat.ts";
export * from "./useAiChatFloatDrag.ts";
export * from "./useAiContext.ts";
export * from "./useStreamReveal.ts";
