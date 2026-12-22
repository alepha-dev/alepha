import { $module, type Alepha } from "alepha";
import { AlephaEmail, EmailProvider } from "alepha/email";

import { NodemailerEmailProvider } from "./providers/NodemailerEmailProvider.ts";

// Exports
export * from "./providers/NodemailerEmailProvider.ts";

/**
 * SMTP for `alepha/email`, on Nodemailer.
 *
 * Registering it makes {@link NodemailerEmailProvider} the app's email
 * provider, configured by `EMAIL_HOST` and the other `EMAIL_*` variables.
 *
 * It does not run on Cloudflare Workers, which have no `node:net`: send
 * through `AlephaEmailCloudflare` from `alepha/email/cloudflare` there.
 *
 * @example
 * ```ts
 * import { AlephaEmailSmtp } from "@alepha/smtp";
 *
 * alepha.with(AlephaEmailSmtp);
 * ```
 *
 * @module alepha.email.smtp
 */
export const AlephaEmailSmtp = $module({
  name: "alepha.email.smtp",
  services: [NodemailerEmailProvider],
  imports: [AlephaEmail],
  register: (alepha: Alepha) =>
    alepha.with({
      optional: true,
      provide: EmailProvider,
      use: NodemailerEmailProvider,
    }),
});
