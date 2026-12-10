import { AccountDialog } from "@alepha/ui/account";
import { $settingsSection } from "@alepha/ui/settings";
import { $inject } from "alepha";
import { $client } from "alepha/server/links";
import { Send } from "lucide-react";
import { createElement } from "react";

import type { ChatTelegramController } from "../../../../api/controllers/ChatTelegramController.ts";

/**
 * Chat's section of the account dialog: linking and unlinking Telegram bots
 * configured on the user's projects (#E202, #Q4902). Opened from `?account=telegram`.
 *
 * ⚠️ Icons use `createElement(Icon)`, never JSX, because this class is loaded
 * eagerly in the server graph.
 */
export class ChatAccountSections {
  protected readonly account = $inject(AccountDialog);
  protected readonly telegramApi = $client<ChatTelegramController>();

  telegram = $settingsSection({
    dialog: this.account.dialog,
    name: "telegram",
    label: "Telegram",
    labelKey: "account.nav.telegram",
    icon: createElement(Send),
    group: "Lore",
    groupKey: "account.nav.group.lore",
    order: 105,
    can: () => this.telegramApi.listMyTelegramLinks.can(),
    lazy: () => import("./AccountTelegram.tsx"),
  });
}
