import { DiscordTransport, MemoryDiscordTransport } from "@alepha/discord";
import { AlephaSigil, SigilSinkProvider } from "@alepha/lore/sigil";
import { adminRouterOptionsAtom } from "@alepha/ui/admin";
import { LoreBuildApi } from "@lore/build/api";
import { LoreBuildMcp } from "@lore/build/mcp";
import { LoreBuildWeb } from "@lore/build/web";
import { LoreChatApi } from "@lore/chat/api";
import { LoreChatMcp } from "@lore/chat/mcp";
import { LoreChatWeb } from "@lore/chat/web";
import {
  LoreCoreApi,
  LoreEmailShellProvider,
  LoreFileAccessProvider,
  LoreInboxRecipientProvider,
  LoreNotificationPreferences,
  LoreOAuthScopes,
} from "@lore/core/api";
import { LoreCoreMcp } from "@lore/core/mcp";
import { LoreCoreWeb, ProjectScopeGrants } from "@lore/core/web";
import { LorePlanRequirementsApi } from "@lore/plan-requirements/api";
import { LorePlanRequirementsMcp } from "@lore/plan-requirements/mcp";
import { LorePlanRequirementsWeb } from "@lore/plan-requirements/web";
import { LorePlanApi } from "@lore/plan/api";
import { LorePlanMcp } from "@lore/plan/mcp";
import { LorePlanWeb } from "@lore/plan/web";
import { LorePromptsApi } from "@lore/prompts/api";
import { LorePromptsMcp } from "@lore/prompts/mcp";
import { LorePromptsWeb } from "@lore/prompts/web";
import { LoreRememberApi } from "@lore/remember/api";
import { LoreRememberMcp } from "@lore/remember/mcp";
import { LoreRememberWeb } from "@lore/remember/web";
import { LoreShipApi, DeployJobs } from "@lore/ship/api";
import { LoreShipMcp } from "@lore/ship/mcp";
import { LoreShipWeb } from "@lore/ship/web";
import { Alepha, run } from "alepha";
import { FileAccessProvider } from "alepha/api/files";
import { jobConfig } from "alepha/api/jobs";
import {
  NotificationEmailShellProvider,
  NotificationInboxRecipientProvider,
  NotificationPreferenceProvider,
} from "alepha/api/notifications";
import { oauthOptions } from "alepha/api/oauth";
import { CaptchaProvider, TurnstileCaptchaProvider } from "alepha/captcha";
import { AlephaEmailCloudflare } from "alepha/email/cloudflare";
import { ScopeGrantsProvider } from "alepha/server/links";

import { loreAdminOptions } from "@/web/admin/adminChrome.tsx";
import { LoreWebAdmin } from "@/web/admin/index.ts";
import { LoreAssistantWeb } from "@/web/assistant/index.ts";
import { LorePhoneWeb } from "@/web/phone/index.ts";

import { LoreMobileApi } from "./native/LoreMobileApi.ts";
import { loreMobileClient } from "./native/loreMobileClient.ts";
import { LoreOtaApi } from "./native/LoreOtaApi.ts";
import { LoreSigilSinkProvider } from "./providers/LoreSigilSinkProvider.ts";

const alepha = Alepha.create({
  env: {
    APP_NAME: "LORE",
  },
});

// Before any module: the job provider creates its sweep cron when it is
// constructed. See `DeployJobs.JOB_SWEEP` (#Q2478).
alepha.set(jobConfig, {
  ...alepha.store.get(jobConfig),
  ...DeployJobs.JOB_SWEEP,
});

// Cloudflare Email Sending over REST (`CLOUDFLARE_ACCOUNT_ID` +
// `CLOUDFLARE_API_TOKEN`). Registered only in production; skipped in
// `alepha dev` so local mail goes to `${DATA_DIR}/emails`.
if (alepha.isProduction()) {
  alepha.with(AlephaEmailCloudflare);
}

// SMTP, for a self-hosted instance that has a mail server. Registered only
// when EMAIL_HOST is set, because `AlephaEmailSmtp` substitutes
// `EmailProvider` unconditionally and a transport pointed at nothing would
// fail every send. Without it the container falls through to
// `LocalEmailProvider`, which writes mail to `${DATA_DIR}/emails` — a useful
// escape hatch for an operator with no SMTP, and the reason
// `verifyEmailRequired` and `resetPasswordAllowed` are off until this is
// configured (see `AppSecurityProvider`). The import stays dynamic so an
// instance with no EMAIL_HOST never loads nodemailer at all.
if (alepha.env.EMAIL_HOST) {
  const { AlephaEmailSmtp } = await import("@alepha/smtp");
  alepha.with(AlephaEmailSmtp);
}

// Register the captcha provider BEFORE any module that depends on `alepha/captcha`
// (e.g. `LoreCoreApi` → `RealmController`). The `AlephaCaptcha` module auto-binds the
// memory provider on load; substituting after that point trips the DI guard.
// Register if and only if TURNSTILE_SITE_KEY is present.
if (alepha.env.TURNSTILE_SITE_KEY) {
  alepha.with({ provide: CaptchaProvider, use: TurnstileCaptchaProvider });
}

// The e2e server posts to no real Discord (#Q3616): with
// DISCORD_TRANSPORT=memory a channel's test post and every delivery stay in
// memory, so Settings > Notifications > Channels saves without discord.com and
// a delivery records the post. Before `LoreCoreApi`, whose binding is
// optional so this one wins.
if (alepha.env.DISCORD_TRANSPORT === "memory") {
  alepha.with({ provide: DiscordTransport, use: MemoryDiscordTransport });
}

// Widen the framework's creator-only `/api/files/:id` policy with
// lore-aware rules (avatars are public-authed, project icons follow
// project visibility, quest attachments require project membership,
// feedback attachments require project ownership).
alepha.with({ provide: FileAccessProvider, use: LoreFileAccessProvider });

// Configure the OAuth 2.1 authorization server BEFORE `LoreCoreApi` (which holds
// the `$realm`). `$realm` merges this value and only overrides `realm`, so
// `resource` and `loginPath` set here are preserved. `loginPath` points at
// Lore's actual login route; the OAuth `authorize` endpoint redirects
// unauthenticated users there.
alepha.set(oauthOptions, {
  realm: "users",
  resource: "/mcp",
  loginPath: "/auth/login",
  // The consent screen is the first page a third party ever sees from Lore -
  // Claude renders it when connecting to the MCP endpoint - so it says which
  // product it is asking on behalf of, and where the grant can be undone.
  productName: "Lore",
  connectionsPath: "/?account=connections",
  // What each scope a connected app may be granted says on the consent
  // screen, and the permissions its token then carries: every project member
  // group for `mcp` and `cli`, nothing under `admin:*`, nothing for `openid`.
  // The policy and its reasons are on the class.
  scopes: LoreOAuthScopes.SCOPES,
  // Lore's own mobile app signs in through the phone's browser (#E253) and
  // gets the session the website would open, not a connected app's grant.
  firstPartyClients: [loreMobileClient],
});

alepha.with(LoreMobileApi);

// Lore's admin chrome (the back-arrow brand + hidden name columns on the
// users table) is set here AND in main.browser.ts — server-only would leave
// the browser rendering default chrome after hydration.
alepha.set(adminRouterOptionsAtom, loreAdminOptions);

// What `action.can()` means inside a project.
//
// ⚠️ At the top of the ENTRY, not in `LoreCoreWeb.register()`, and the two are
// not interchangeable. A module's `register` runs when the module is injected,
// which here is after the `@lore/*` api and MCP modules have already instantiated
// `LinkProvider` - and `LinkProvider` injects `ScopeGrantsProvider`, so the
// substitution arrives as a `TooLateSubstitutionError` and the server does not
// boot. Every other substitution in this file is up here for the same reason.
//
// ⚠️ And in BOTH entries, not only the browser one: `can()` runs during render
// on both sides of hydration, and a control the server renders and the client
// then hides is exactly the drift `LinkProvider.can`'s own comment exists to
// prevent.
alepha.with({ provide: ScopeGrantsProvider, use: ProjectScopeGrants });

// Who an email address belongs to, for the inbox channel. The framework's
// default resolves nobody, which is how an app that has not implemented this
// gets a skipped receipt rather than a crash.
//
// Declared BEFORE `LoreCoreApi`, for the same reason the transport above is:
// `LoreCoreApi` pulls in `alepha/api/notifications`, and a substitution after the
// service is in use is refused.
alepha.with({
  provide: NotificationInboxRecipientProvider,
  use: LoreInboxRecipientProvider,
});

// Whether somebody still wants to be told. A read seam with no table in the
// framework, on purpose: a preference is an app's own product decision, and
// this is Lore's answer. Same ordering constraint as the line above.
alepha.with({
  provide: NotificationPreferenceProvider,
  use: LoreNotificationPreferences,
});

// Branded shell for fragment-based notification emails (UserNotifications,
// ApiKeyNotifications). Full-document templates bypass wrap() automatically.
// Declared BEFORE `LoreCoreApi` for the same DI ordering constraint above.
alepha.with({
  provide: NotificationEmailShellProvider,
  use: LoreEmailShellProvider,
});

// The `@lore/*` modules, core first. Every entry-level substitution above
// comes before them: a substitution recorded after a module resolved what it
// replaces is a `TooLateSubstitutionError`.
alepha.with(LoreCoreApi);
alepha.with(LorePlanApi);
alepha.with(LoreRememberApi);
alepha.with(LoreBuildApi);
alepha.with(LoreShipApi);
// Plan's Requirements (#E153), after the pillars it builds on.
alepha.with(LorePlanRequirementsApi);
// Chat (#E161): core only, so its place after the pillars is a reading order.
alepha.with(LoreChatApi);
// Prompts (#E175): core only, a capability on in a new project (#Q6651).
alepha.with(LorePromptsApi);
// The mobile app's live updates (#Q6174), when OTA_DOWNLOAD_SECRET is set.
alepha.with(LoreOtaApi);
alepha.with(LoreCoreMcp);
alepha.with(LorePlanMcp);
alepha.with(LoreRememberMcp);
alepha.with(LoreBuildMcp);
alepha.with(LoreShipMcp);
alepha.with(LorePlanRequirementsMcp);
alepha.with(LoreChatMcp);
alepha.with(LorePromptsMcp);

// Lore reports to Lore, in process without a loopback HTTP hop.
//
// Both call sites in `SigilSinkProvider` are fail-open, so routing through
// the public URL would add unnecessary network latency and failure modes
// while Lore already holds its own ingest services. The substitution answers
// deliveries in process instead, against `SigilTokenService` and
// `SigilIngestService`.
//
// It must come BEFORE `AlephaSigil`, which registers the provider being
// replaced here.
alepha.with({ provide: SigilSinkProvider, use: LoreSigilSinkProvider });

alepha.with(LoreCoreWeb);
alepha.with(LorePlanWeb);
alepha.with(LoreRememberWeb);
alepha.with(LoreBuildWeb);
alepha.with(LoreShipWeb);
alepha.with(LorePlanRequirementsWeb);
alepha.with(LoreChatWeb);
alepha.with(LorePromptsWeb);
// The assistant's header toggle and dock (#E120), on core's shell registry.
alepha.with(LoreAssistantWeb);
// The bar at the bottom of a phone (#Q6094).
alepha.with(LorePhoneWeb);
alepha.with(AlephaSigil);
alepha.with(LoreWebAdmin);

run(alepha);
