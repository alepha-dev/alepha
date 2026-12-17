import { $inject } from "alepha";
import {
  type NotificationEmailShellInput,
  NotificationEmailShellProvider,
} from "alepha/api/notifications";
import { render } from "alepha/react/email";

import { LoreEmail } from "../notifications/email/LoreEmail.ts";
import { LoreFragmentEmail } from "../notifications/email/LoreFragmentEmail.tsx";

/**
 * Wraps fragment-based notification emails (such as built-in framework auth
 * and security templates from `UserNotifications` and `ApiKeyNotifications`)
 * in `LoreEmailLayout` (#Q5410).
 *
 * Full-document templates (including Lore's own `alepha/react/email`
 * templates) bypass `wrap()` automatically in `NotificationEmailChannel`, so
 * they are never double-wrapped.
 */
export class LoreEmailShellProvider extends NotificationEmailShellProvider {
  protected readonly email = $inject(LoreEmail);
  protected readonly renderShell = render(LoreFragmentEmail);

  public override async wrap(
    input: NotificationEmailShellInput,
  ): Promise<string> {
    return await this.renderShell({
      html: input.html,
      subject: input.subject,
      lang: input.lang,
      dir: this.isRtl(input.lang) ? "rtl" : undefined,
      unsubscribeUrl: input.unsubscribeUrl,
      baseUrl: this.email.baseUrl(),
    });
  }

  protected isRtl(lang?: string): boolean {
    if (!lang) return false;
    return /^(?:ar|he|fa|ur)(?:[-_]|$)/i.test(lang.trim());
  }
}
