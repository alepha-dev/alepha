import { LoreCoreApi } from "@lore/core/api";
import { $module } from "alepha";

import { ChatAgentController } from "./controllers/ChatAgentController.ts";
import { ChatAssistantController } from "./controllers/ChatAssistantController.ts";
import { ChatMessageController } from "./controllers/ChatMessageController.ts";
import { ChatRoomController } from "./controllers/ChatRoomController.ts";
import { ChatTelegramController } from "./controllers/ChatTelegramController.ts";
import { ChatRoomHooks } from "./hooks/ChatRoomHooks.ts";
import { ChatAgentEngine } from "./services/ChatAgentEngine.ts";
import { ChatAgentMemory } from "./services/ChatAgentMemory.ts";
import { ChatAgentMemoryService } from "./services/ChatAgentMemoryService.ts";
import { ChatAgentRunner } from "./services/ChatAgentRunner.ts";
import { ChatAgentService } from "./services/ChatAgentService.ts";
import { ChatAudience } from "./services/ChatAudience.ts";
import { ChatBuckets } from "./services/ChatBuckets.ts";
import { ChatChannelRooms } from "./services/ChatChannelRooms.ts";
import { ChatFileAccess } from "./services/ChatFileAccess.ts";
import {
  ChatGatewayRegistry,
  TelegramBotTransport,
} from "./services/ChatGateway.ts";
import { ChatHostPreamble } from "./services/ChatHostPreamble.ts";
import { ChatHostSessions } from "./services/ChatHostSessions.ts";
import { ChatLifecycle } from "./services/ChatLifecycle.ts";
import { ChatLive } from "./services/ChatLive.ts";
import { ChatMentionNotifier } from "./services/ChatMentionNotifier.ts";
import { ChatMentionParser } from "./services/ChatMentionParser.ts";
import { ChatMessageService } from "./services/ChatMessageService.ts";
import { ChatPendingCallService } from "./services/ChatPendingCallService.ts";
import { ChatPersonalRoomService } from "./services/ChatPersonalRoomService.ts";
import { ChatPromptBridge } from "./services/ChatPromptBridge.ts";
import { ChatRoomMerge } from "./services/ChatRoomMerge.ts";
import { ChatRoomService } from "./services/ChatRoomService.ts";
import { ChatTelegramService } from "./services/ChatTelegramService.ts";
import { ChatTyping } from "./services/ChatTyping.ts";

/**
 * The server half of `@lore/chat` (#E161): project rooms, where members talk
 * to each other and to the Lore agent.
 *
 * It depends on `@lore/core` only: a feature that spans two modules goes
 * through a core registry or a core link, never through an import of another
 * feature module (`check:conventions`). The agent is not here: the app's
 * assistant registers on this package's registries.
 *
 * Registered by `apps/lore/src/main.server.ts`, after every entry-level
 * substitution.
 *
 * @module
 */
export const LoreChatApi = $module({
  name: "lore.chat.api",
  imports: [LoreCoreApi],
  services: [
    ChatRoomService,
    ChatRoomHooks,
    ChatRoomMerge,
    ChatLifecycle,
    ChatBuckets,
    ChatFileAccess,
    ChatRoomController,
    ChatAudience,
    ChatLive,
    ChatGatewayRegistry,
    TelegramBotTransport,
    ChatMentionParser,
    ChatMessageService,
    ChatMentionNotifier,
    ChatTyping,
    ChatAgentMemory,
    ChatAgentMemoryService,
    ChatAgentEngine,
    ChatHostPreamble,
    ChatHostSessions,
    ChatPendingCallService,
    ChatAgentService,
    ChatAgentRunner,
    ChatPersonalRoomService,
    ChatMessageController,
    ChatAgentController,
    ChatAssistantController,
    // Room channels (#Q4052): registered on core's registry at boot.
    ChatChannelRooms,
    // Prompt `room` arg, `daily-brief` built-in, and prompt-reply posting (#Q4900).
    ChatPromptBridge,
    // Telegram chat gateway (#Q4902).
    ChatTelegramService,
    ChatTelegramController,
  ],
});

export { ChatAgentController } from "./controllers/ChatAgentController.ts";
export { ChatAssistantController } from "./controllers/ChatAssistantController.ts";
export { ChatMessageController } from "./controllers/ChatMessageController.ts";
export { ChatRoomController } from "./controllers/ChatRoomController.ts";
export { ChatTelegramController } from "./controllers/ChatTelegramController.ts";
export { type ChatAgent, chatAgents } from "./entities/chatAgents.ts";
export { type ChatMention, chatMentions } from "./entities/chatMentions.ts";
export { type ChatMessage, chatMessages } from "./entities/chatMessages.ts";
export {
  type ChatPendingCall,
  chatPendingCalls,
} from "./entities/chatPendingCalls.ts";
export { type ChatReaction, chatReactions } from "./entities/chatReactions.ts";
export { ChatBuckets } from "./services/ChatBuckets.ts";
export { chatRoomMembers } from "./entities/chatRoomMembers.ts";
export { type ChatRoom, chatRooms } from "./entities/chatRooms.ts";
export { type ChatSession, chatSessions } from "./entities/chatSessions.ts";
export {
  type ChatTelegramBot,
  chatTelegramBots,
} from "./entities/chatTelegramBots.ts";
export {
  type ChatTelegramLink,
  chatTelegramLinks,
} from "./entities/chatTelegramLinks.ts";
export { ChatAgentRunner } from "./services/ChatAgentRunner.ts";
export {
  ChatHostPreamble,
  type ChatPageContext,
} from "./services/ChatHostPreamble.ts";
export {
  ChatHostSessions,
  type ChatHostStartResult,
  type ChatHostTarget,
} from "./services/ChatHostSessions.ts";
export {
  ChatAgentEngine,
  type ChatAgentEngineRefusal,
  type ChatAgentEngineRefusalCode,
  type ChatAgentEngineResolved,
  type ChatAgentEngineResult,
} from "./services/ChatAgentEngine.ts";
export { ChatAgentMemory } from "./services/ChatAgentMemory.ts";
export { ChatAgentMemoryService } from "./services/ChatAgentMemoryService.ts";
export {
  type AssistantConversationResource,
  type AssistantSendResult,
  type AssistantStatusResource,
  ChatPersonalRoomService,
} from "./services/ChatPersonalRoomService.ts";
export { ChatPromptBridge } from "./services/ChatPromptBridge.ts";
export { ChatAgentService } from "./services/ChatAgentService.ts";
export {
  type ChatMessageResource,
  chatMessageResourceSchema,
} from "./schemas/chatMessageResourceSchema.ts";
export {
  CHAT_AGENT_SOURCES,
  type ChatAgentBody,
  type ChatAgentResource,
  type ChatAgentSource,
  chatAgentBodySchema,
  chatAgentResourceSchema,
} from "./schemas/chatAgentResourceSchema.ts";
export { ChatAudience } from "./services/ChatAudience.ts";
export { ChatLifecycle } from "./services/ChatLifecycle.ts";
export { ChatLive } from "./services/ChatLive.ts";
export { ChatMentionNotifier } from "./services/ChatMentionNotifier.ts";
export { ChatMessageService } from "./services/ChatMessageService.ts";
export { ChatPendingCallService } from "./services/ChatPendingCallService.ts";
export { ChatTyping } from "./services/ChatTyping.ts";
export {
  type ChatGatewayInlineButton,
  type ChatGatewayListener,
  ChatGatewayRegistry,
  TelegramBotTransport,
} from "./services/ChatGateway.ts";
export { ChatRoomService } from "./services/ChatRoomService.ts";
export {
  ChatTelegramService,
  type MyTelegramLinkResource,
  type TelegramBotConfigResource,
  type TelegramUpdate,
} from "./services/ChatTelegramService.ts";
