import { $inject, z } from "alepha";
import {
  $route,
  ForbiddenError,
  NotFoundError,
  ServerSiteGateProvider,
} from "alepha/server";
import { safeRedirectPath } from "alepha/server/auth";

import { LORE_PERSONA_PATH } from "../shared/personaPaths.ts";
import { PersonaSignInService } from "./PersonaSignInService.ts";

/**
 * The app's persona route (#E186), `/_lore/persona`.
 *
 * - `GET ?ticket=`: a ticket Lore minted (Open as, an agent, the Playwright
 *   fixture). 404 unless the copy's mode is `agents` or `local`, and for any
 *   ticket that does not verify. On a protected copy the route is open, and a
 *   valid ticket also passes the site gate.
 * - `POST`: a picker card of a local build, by the persona's id. 404
 *   unless the mode is `local` (a server bound to a loopback address), the
 *   request came straight to it (no proxy header, a loopback `Host`), and
 *   the persona is in the snapshot, posted from a page of the same site
 *   (its `Origin` or `Referer`), and on a protected copy only from a
 *   browser that passed the gate. A POST rather than a GET, so a link
 *   cannot sign a visitor in, and same-origin, so a form another site
 *   submits cannot either.
 *
 * Both answer a redirect to an in-app path (`safeRedirectPath`), with
 * `Cache-Control: no-store` and `Referrer-Policy: no-referrer`: the ticket
 * leaves the URL at once and is never sent on as a referrer.
 */
export class LorePersonaController {
  protected readonly personas = $inject(PersonaSignInService);
  protected readonly gate = $inject(ServerSiteGateProvider);

  public readonly ticket = $route({
    method: "GET",
    path: LORE_PERSONA_PATH,
    silent: true,
    schema: {
      query: z.object({ ticket: z.text({ size: "long" }).optional() }),
    },
    handler: async ({ query, reply, cookies }) => {
      this.private(reply);
      const ticket = await this.personas.spend(query.ticket ?? "");
      await this.personas.signIn(ticket.persona, cookies, "ticket");
      await this.gate.pass(reply);
      reply.redirect(safeRedirectPath(ticket.redirect), 302);
    },
  });

  public readonly card = $route({
    method: "POST",
    path: LORE_PERSONA_PATH,
    silent: true,
    schema: {
      body: z.object({
        persona: z.text(),
        redirect: z.text({ size: "long" }).optional(),
      }),
    },
    handler: async (request) => {
      const { body, reply, cookies } = request;
      this.private(reply);
      // The route is open on the gate for the ticket's sake; a card has no
      // ticket, so on a protected copy it needs the gate passed, as the
      // login page it sits on did.
      if (this.gate.enabled && !(await this.gate.hasPassed(request))) {
        throw new NotFoundError("Not found");
      }
      // A form another site auto-submits would sign a visitor in as a
      // persona of this copy (login CSRF): only this site's own page posts.
      if (!this.sameOrigin(request)) {
        throw new ForbiddenError("A persona card posts from this site only.");
      }
      const persona = this.personas.fromCard(body.persona, request.headers);
      await this.personas.signIn(persona, cookies, "card");
      reply.redirect(safeRedirectPath(body.redirect), 303);
    },
  });

  /**
   * Whether the request comes from a page of this site: its `Origin`, else
   * its `Referer`, names this origin. A request naming neither is refused.
   */
  protected sameOrigin(request: {
    url: URL;
    headers: Record<string, string | undefined>;
  }): boolean {
    const from = request.headers.origin ?? request.headers.referer;
    if (!from) return false;
    try {
      return new URL(from).host === request.url.host;
    } catch {
      return false;
    }
  }

  protected private(reply: {
    setHeader(name: string, value: string): unknown;
  }) {
    reply.setHeader("cache-control", "no-store");
    reply.setHeader("referrer-policy", "no-referrer");
  }
}
