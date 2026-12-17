import { AlephaSigil } from "@alepha/lore/sigil";
import { adminRouterOptionsAtom } from "@alepha/ui/admin";
import { LoreBuildWeb } from "@lore/build/web";
import { LoreChatWeb } from "@lore/chat/web";
import { LoreCoreWeb } from "@lore/core/web";
import { ProjectScopeGrants } from "@lore/core/web";
import { LorePlanRequirementsWeb } from "@lore/plan-requirements/web";
import { LorePlanWeb } from "@lore/plan/web";
import { LorePromptsWeb } from "@lore/prompts/web";
import { LoreRememberWeb } from "@lore/remember/web";
import { LoreShipWeb } from "@lore/ship/web";
import { Alepha, run } from "alepha";
import { ScopeGrantsProvider } from "alepha/server/links";

import { loreAdminOptions } from "@/web/admin/adminChrome.tsx";
import { LoreWebAdmin } from "@/web/admin/index.ts";
import { LoreAssistantWeb } from "@/web/assistant/index.ts";

const alepha = Alepha.create();

alepha.set(adminRouterOptionsAtom, loreAdminOptions);

// What `action.can()` means inside a project.
//
// ⚠️ Declared in BOTH entries rather than in `LoreCoreWeb.register()`, which is
// the tempting single place and does not work: `main.server.ts` injects the
// web module last, by which point `LinkProvider` is already built and the
// substitution is a `TooLateSubstitutionError`. And it has to reach the server
// anyway - `can()` runs during render on both sides of hydration, and a
// control the server renders and the client then hides is exactly the drift
// `LinkProvider.can`'s own comment exists to prevent.
alepha.with({ provide: ScopeGrantsProvider, use: ProjectScopeGrants });

// Every `@lore/*` web module, as in `main.server.ts`: SSR and hydration read
// the same page registry, so both entries register the same pages.
alepha.with(LoreCoreWeb);
alepha.with(LorePlanWeb);
alepha.with(LoreRememberWeb);
alepha.with(LoreBuildWeb);
alepha.with(LoreShipWeb);
// Plan's Requirements (#E153), after Plan's web module it extends.
alepha.with(LorePlanRequirementsWeb);
// Chat (#E161).
alepha.with(LoreChatWeb);
// Prompts (#E175).
alepha.with(LorePromptsWeb);
// The assistant's header toggle and dock (#E120), on core's shell registry.
alepha.with(LoreAssistantWeb);
alepha.with(AlephaSigil);
alepha.with(LoreWebAdmin);

run(alepha);
