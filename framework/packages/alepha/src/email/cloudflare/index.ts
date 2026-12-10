import { $module, type Alepha } from "alepha";
import { AlephaEmail, EmailProvider } from "alepha/email";

import { CloudflareEmailProvider } from "./providers/CloudflareEmailProvider.ts";

// Exports
export * from "./providers/CloudflareEmailProvider.ts";

/**
 * Plugin for Alepha Email that sends through Cloudflare's Email Sending API
 * via a Workers binding or, off Workers, the REST API when
 * `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` are set.
 *
 * @see {@link CloudflareEmailProvider}
 * @module alepha.email.cloudflare
 */
export const AlephaEmailCloudflare = $module({
  name: "alepha.email.cloudflare",
  services: [CloudflareEmailProvider],
  // Gate the substitution on `isServerless()` or off-Workers REST credentials
  // (outside tests) so apps can register this module unconditionally — the
  // build path needs to see the service to emit the wrangler `send_email`
  // binding, while `yarn start` / `yarn dev` / tests without REST credentials
  // fall through to AlephaEmail's defaults (LocalEmailProvider /
  // MemoryEmailProvider).
  register: (alepha: Alepha) => {
    const hasRestCredentials =
      !alepha.isTest() &&
      Boolean(alepha.env.CLOUDFLARE_ACCOUNT_ID) &&
      Boolean(alepha.env.CLOUDFLARE_API_TOKEN);
    if (alepha.isServerless() || hasRestCredentials) {
      alepha.with({
        optional: true,
        provide: EmailProvider,
        use: CloudflareEmailProvider,
      });
    }
    return alepha.with(AlephaEmail);
  },
});
