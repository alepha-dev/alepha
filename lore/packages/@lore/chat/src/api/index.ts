import { LoreCoreApi } from "@lore/core/api";
import { CardFormat } from "@lore/core/schemas";
import { $module } from "alepha";
import { AlephaLock } from "alepha/lock";
import { bodyParserOptions } from "alepha/server";

import { BotController } from "./controllers/BotController.ts";
import { ChatAssistantController } from "./controllers/ChatAssistantController.ts";
import { ChatMessageController } from "./controllers/ChatMessageController.ts";
import { ChatRoomController } from "./controllers/ChatRoomController.ts";
import { ChatRoomHooks } from "./hooks/ChatRoomHooks.ts";
import { BotEngine } from "./services/BotEngine.ts";
import { BotMemoryService } from "./services/BotMemoryService.ts";
import { BotRunner } from "./services/BotRunner.ts";
import { BotService } from "./services/BotService.ts";
import { ChatAudience } from "./services/ChatAudience.ts";
import { ChatAudits } from "./services/ChatAudits.ts";
import { ChatBuckets } from "./services/ChatBuckets.ts";
import { ChatCardPinService } from "./services/ChatCardPinService.ts";
import { ChatCardService } from "./services/ChatCardService.ts";
import { ChatChannelRooms } from "./services/ChatChannelRooms.ts";
import { ChatCredentials } from "./services/ChatCredentials.ts";
import { ChatFileAccess } from "./services/ChatFileAccess.ts";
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
import { ChatReports } from "./services/ChatReports.ts";
import { ChatRoomInspectorService } from "./services/ChatRoomInspectorService.ts";
import { ChatRoomMerge } from "./services/ChatRoomMerge.ts";
import { ChatRoomService } from "./services/ChatRoomService.ts";
import { ChatSerializer } from "./services/ChatSerializer.ts";
import { ChatSessionWakes } from "./services/ChatSessionWakes.ts";
import { ChatStreamParser } from "./services/ChatStreamParser.ts";
import { ChatTurnCalls } from "./services/ChatTurnCalls.ts";
import { ChatTyping } from "./services/ChatTyping.ts";
import { JobCheckTimesService } from "./services/JobCheckTimesService.ts";
import { JobRunReader } from "./services/JobRunReader.ts";
import { JobSessionService } from "./services/JobSessionService.ts";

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
  imports: [LoreCoreApi, AlephaLock],
  services: [
    ChatRoomService,
    ChatAudits,
    ChatRoomHooks,
    ChatRoomMerge,
    ChatLifecycle,
    ChatBuckets,
    ChatFileAccess,
    // Its messages, as something to report (#Q6165): registers itself.
    ChatReports,
    ChatRoomController,
    ChatAudience,
    ChatLive,
    ChatMentionParser,
    ChatMessageService,
    ChatRoomInspectorService,
    ChatMentionNotifier,
    ChatTyping,
    BotMemoryService,
    BotEngine,
    ChatHostPreamble,
    ChatStreamParser,
    ChatHostSessions,
    ChatSerializer,
    ChatPendingCallService,
    BotService,
    BotRunner,
    ChatPersonalRoomService,
    // Bot answers' cards and their answers, and the calls a turn made,
    // which a card's source names (#E249).
    ChatCardPinService,
    ChatCardService,
    ChatTurnCalls,
    // The credentials a tool answered a bot, hidden in its room (#Q5896).
    ChatCredentials,
    // Wakes of an Agents session (#Q5803).
    ChatSessionWakes,
    ChatMessageController,
    BotController,
    ChatAssistantController,
    // Room channels (#Q4052): registered on core's registry at boot.
    ChatChannelRooms,
    // Prompt `room` arg and prompt-reply posting (#Q4900).
    ChatPromptBridge,
    // What a job's commands say of themselves while they run (#Q6543).
    JobRunReader,
    JobCheckTimesService,
    // Session-backed prompt & agent-run jobs (#E236, #Q5597).
    JobSessionService,
  ],
  register: (alepha) => {
    // A mockup's page travels in a `card_show` call (#Q5989), quotes and line
    // breaks escaped, over the 100 KB a request body has by default.
    const body = alepha.store.get(bodyParserOptions);
    alepha.store.set(bodyParserOptions, {
      ...body,
      limit: Math.max(body.limit, CardFormat.MAX_DESIGN_BYTES * 2 + 100_000),
    });
  },
});

export { BotController } from "./controllers/BotController.ts";
export { ChatAudits } from "./services/ChatAudits.ts";
export { ChatAssistantController } from "./controllers/ChatAssistantController.ts";
export { ChatMessageController } from "./controllers/ChatMessageController.ts";
export { ChatRoomController } from "./controllers/ChatRoomController.ts";
export { type BotMemory, botMemories } from "./entities/botMemories.ts";
export { type Bot, bots } from "./entities/bots.ts";
export {
  type ChatCardAnswer,
  chatCardAnswers,
} from "./entities/chatCardAnswers.ts";
export { type ChatTurnCall, chatTurnCalls } from "./entities/chatTurnCalls.ts";
export {
  type ChatCredential,
  chatCredentials,
} from "./entities/chatCredentials.ts";
export { ChatCredentials } from "./services/ChatCredentials.ts";
export { CredentialMask } from "./services/CredentialMask.ts";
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
  type ChatSessionOrder,
  chatSessionOrders,
} from "./entities/chatSessionOrders.ts";
export { ChatSessionOrderService } from "./services/ChatSessionOrderService.ts";
export { BotRunner } from "./services/BotRunner.ts";
export {
  ChatHostPreamble,
  type ChatPageContext,
} from "./services/ChatHostPreamble.ts";
export {
  ChatStreamParser,
  type TurnParseResult,
  type TurnStreamState,
  type TurnToolStep,
} from "./services/ChatStreamParser.ts";
export {
  ChatHostSessions,
  type ChatHostStartResult,
  type ChatHostTarget,
} from "./services/ChatHostSessions.ts";
export {
  BotEngine,
  type BotEngineRefusal,
  type BotEngineRefusalCode,
  type BotEngineResolved,
  type BotEngineResult,
} from "./services/BotEngine.ts";
export { BotMemoryService } from "./services/BotMemoryService.ts";
export {
  type AssistantConversationResource,
  type AssistantSendResult,
  type AssistantStatusResource,
  ChatPersonalRoomService,
} from "./services/ChatPersonalRoomService.ts";
export { ChatPromptBridge } from "./services/ChatPromptBridge.ts";
export { BotService } from "./services/BotService.ts";
export {
  type ChatMessageResource,
  chatMessageResourceSchema,
} from "./schemas/chatMessageResourceSchema.ts";
export {
  BOT_SOURCES,
  type BotBody,
  type BotResource,
  type BotSource,
  type ChatSource,
  botBodySchema,
  botResourceSchema,
} from "./schemas/botResourceSchema.ts";
export { ChatAudience } from "./services/ChatAudience.ts";
export { ChatCardPinService } from "./services/ChatCardPinService.ts";
export { ChatCardService } from "./services/ChatCardService.ts";
export { ChatTurnCalls } from "./services/ChatTurnCalls.ts";
export { ChatLifecycle } from "./services/ChatLifecycle.ts";
export { ChatLive } from "./services/ChatLive.ts";
export { ChatMentionNotifier } from "./services/ChatMentionNotifier.ts";
export { ChatMessageService } from "./services/ChatMessageService.ts";
export { ChatRoomInspectorService } from "./services/ChatRoomInspectorService.ts";
export { ChatPendingCallService } from "./services/ChatPendingCallService.ts";
export {
  type ChatSessionWakeOutcome,
  type ChatSessionWakeRequest,
  ChatSessionWakes,
} from "./services/ChatSessionWakes.ts";
export {
  type ChatSessionWake,
  chatSessionWakes,
} from "./entities/chatSessionWakes.ts";
export {
  type ChatSessionWakeResource,
  chatSessionWakeResourceSchema,
} from "./schemas/chatSessionWakeResourceSchema.ts";
export {
  type ChatMessageWake,
  chatMessageWakeSchema,
} from "./schemas/chatMessageWakeSchema.ts";
export { ChatTyping } from "./services/ChatTyping.ts";
export { ChatRoomService } from "./services/ChatRoomService.ts";
export { type JobCheckTimes, jobCheckTimes } from "./entities/jobCheckTimes.ts";
export { JobCheckTimesService } from "./services/JobCheckTimesService.ts";
export { JobSessionService } from "./services/JobSessionService.ts";
export {
  type AssistantAgentId,
  assistantAgentIdSchema,
} from "./schemas/assistantAgentIdSchema.ts";
