import { LoreCoreWeb } from "@lore/core/web";
import { $module } from "alepha";

import { ChatRouter } from "./app/ChatRouter.ts";
import { ChatProjectLoader } from "./app/loaders/ChatProjectLoader.ts";
import { BotUiRegistry } from "./app/services/BotUiRegistry.ts";
import { ChatFeedHub } from "./app/services/ChatFeedHub.ts";
import { ChatI18n } from "./app/services/ChatI18n.ts";
import { ChatUnread } from "./app/services/ChatUnread.ts";
import { ToolTrace } from "./app/services/toolTrace.ts";
import { ChatShell } from "./app/shell/ChatShell.ts";
import type chatEn from "./locales/en.ts";

/**
 * The browser-safe half of `@lore/chat` (#E161): its pages and its part of
 * the project shell.
 *
 * Registered by BOTH entries, `main.server.ts` and `main.browser.ts`: the
 * server renders and the browser hydrates from the same page registry.
 *
 * It imports another package's `./api` or `./mcp` as `import type` only.
 *
 * @module
 */
export const LoreChatWeb = $module({
  name: "lore.chat.web",
  // Core first: booting this module alone boots what it depends on.
  // The member's live feed is core's (#Q4759): chat only listens to it.
  imports: [LoreCoreWeb],
  register(alepha) {
    // Injected rather than listed in `services`, as every package does: a
    // listed service is tagged with this module.
    alepha.inject(ChatI18n);
    alepha.with(ChatRouter);
    // At boot, as every service a page injects: the container is locked
    // once the app has started.
    alepha.with(ChatFeedHub);
    alepha.with(ChatUnread);
    alepha.with(BotUiRegistry);
    alepha.with(ToolTrace);
    alepha.inject(ChatProjectLoader);
    alepha.inject(ChatShell);
  },
});

export {
  default as AssistantWriteCard,
  type AssistantWriteCardProps,
} from "./app/components/AssistantWriteCard.tsx";
export {
  assistantConfirmTitle,
  type ConfirmClause,
  type ConfirmNoun,
  type ConfirmTitle,
  type ConfirmVerb,
} from "./app/components/assistantConfirmTitle.ts";
export { ChatI18n } from "./app/services/ChatI18n.ts";
export { ChatRouter } from "./app/ChatRouter.ts";
export { useChatToolSummary } from "./app/hooks/useChatToolSummary.ts";
export { BotUiRegistry } from "./app/services/BotUiRegistry.ts";
export {
  default as CardInputPanel,
  type CardInputPanelProps,
} from "./app/components/cards/CardInputPanel.tsx";
export {
  default as CardPin,
  type CardPinProps,
} from "./app/components/cards/CardPin.tsx";
export {
  default as CardView,
  type CardViewProps,
} from "./app/components/cards/CardView.tsx";
export {
  default as BotCreateDialog,
  type BotCreateDialogProps,
} from "./app/components/settings/BotCreateDialog.tsx";
export { botPageId } from "./app/components/settings/botPageId.ts";
export { chatUnreadAtom } from "./app/atoms/chatUnreadAtom.ts";
export { ChatFeedHub } from "./app/services/ChatFeedHub.ts";
export { ChatShell } from "./app/shell/ChatShell.ts";
export { ToolTrace } from "./app/services/toolTrace.ts";

/**
 * Chat's router in the app's router registry (#Q3187).
 */
declare module "alepha/react/router" {
  interface Routers {
    loreChat: ChatRouter;
  }
}

declare module "alepha/react/i18n" {
  interface Dictionaries {
    loreChat: typeof chatEn;
  }
}
