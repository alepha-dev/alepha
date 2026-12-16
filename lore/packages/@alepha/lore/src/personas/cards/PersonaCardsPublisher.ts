import { $hook, $inject, Alepha } from "alepha";
import { ServerHelmetProvider } from "alepha/server";

import { PersonaSignInService } from "../server/PersonaSignInService.ts";
import { lorePersonaCardsAtom } from "./lorePersonaCardsAtom.ts";

/**
 * Puts a local build's personas on its login page (#Q4600): at each
 * server render, the snapshot (`LORE_PERSONAS`, `local` mode only) goes
 * into {@link lorePersonaCardsAtom}, which the page reads in the browser.
 * A page rendered for a request a proxy forwarded, or one not addressed to
 * a loopback name, gets no cards (#Q5278): the POST would refuse them.
 *
 * The avatars are loaded by the visitor's browser from Lore, so Lore's
 * origin joins the page's `img-src` while there are cards: the default is
 * `'self' data: blob:`, which would block every picture. A card whose image
 * does not load shows initials.
 */
export class PersonaCardsPublisher {
  protected readonly alepha = $inject(Alepha);
  protected readonly personas = $inject(PersonaSignInService);

  protected readonly publish = $hook({
    on: "start",
    handler: () => {
      if (this.alepha.isBrowser()) return;
      const personas = this.personas.snapshot()?.personas ?? [];
      const origins = new Set<string>();
      for (const persona of personas) {
        if (!persona.avatar) continue;
        try {
          origins.add(new URL(persona.avatar).origin);
        } catch {
          // Not a URL: the card shows initials.
        }
      }
      if (origins.size > 0 && this.alepha.has(ServerHelmetProvider)) {
        this.alepha
          .inject(ServerHelmetProvider)
          .addCspSource("img-src", ...origins);
      }
      this.alepha.events.on("react:server:render:begin", ({ request }) => {
        const shown =
          request && this.personas.direct(request.headers) ? personas : [];
        this.alepha.store.set(lorePersonaCardsAtom, {
          personas: shown.map((it) => ({
            id: it.id,
            number: it.number,
            name: it.name,
            ...(it.title ? { title: it.title } : {}),
            ...(it.role ? { role: it.role } : {}),
            ...(it.avatar ? { avatar: it.avatar } : {}),
          })),
        });
      });
    },
  });
}
