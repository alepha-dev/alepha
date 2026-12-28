import { DialogHosts } from "@alepha/ui";
import type { UserPreferenceController } from "@lore/core/api";
import { BotConsent } from "@lore/core/web";
import { $hook, $inject, Alepha } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { currentUserAtom } from "alepha/security";
import { $client } from "alepha/server/links";

import { nativeBotConsentAtom } from "./nativeBotConsentAtom.ts";
import NativeBotConsentDialog from "./NativeBotConsentDialog.tsx";

/**
 * The app asks, before a person's first message to a bot, whether what they
 * write may go to an AI service (#Q5952, App Store guideline 5.1.2(i)).
 *
 * Asked once a person: the answer is kept with their account, so another
 * phone does not ask again. A refusal is kept nowhere, and the next message
 * to a bot asks again.
 */
export class NativeBotConsent extends BotConsent {
  protected static readonly KEY = "bot-consent";

  protected readonly log = $logger();
  protected readonly alepha = $inject(Alepha);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly dialogs = $inject(DialogHosts);
  protected readonly preferences = $client<UserPreferenceController>();

  /**
   * Who agreed, as far as this run of the app knows.
   */
  protected readonly agreed = new Set<string>();
  protected asking?: Promise<boolean>;
  protected settle?: (agreed: boolean) => void;

  protected readonly onConfigure = $hook({
    on: "configure",
    handler: () => {
      this.dialogs.register(NativeBotConsentDialog);
    },
  });

  public override async ask(): Promise<boolean> {
    const userId = this.alepha.store.get(currentUserAtom)?.id;
    if (!userId || this.agreed.has(userId)) {
      return true;
    }
    // Two sends at once are one question.
    this.asking ??= this.question(userId).finally(() => {
      this.asking = undefined;
    });
    return await this.asking;
  }

  /**
   * What the person pressed.
   */
  public answer(agreed: boolean): void {
    this.alepha.store.set(nativeBotConsentAtom, false);
    this.settle?.(agreed);
    this.settle = undefined;
  }

  protected async question(userId: string): Promise<boolean> {
    const params = { key: NativeBotConsent.KEY };
    try {
      const { value } = await this.preferences.getMyPreference({ params });
      if (value?.agreedAt) {
        this.agreed.add(userId);
        return true;
      }
    } catch (error) {
      this.log.warn("Could not read the answer given before: asking", error);
    }

    const agreed = await new Promise<boolean>((resolve) => {
      this.settle = resolve;
      this.alepha.store.set(nativeBotConsentAtom, true);
    });
    if (!agreed) {
      return false;
    }
    this.agreed.add(userId);
    try {
      await this.preferences.changeMyPreference({
        params,
        body: { set: { agreedAt: this.dateTime.nowISOString() } },
      });
    } catch (error) {
      this.log.warn("Could not keep the answer: it is asked again", error);
    }
    return true;
  }
}
