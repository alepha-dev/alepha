import { $inject, z } from "alepha";
import {
  $route,
  ForbiddenError,
  NotFoundError,
  ServerSiteGateProvider,
} from "alepha/server";
import { alephaServerAuthRoutes, safeRedirectPath } from "alepha/server/auth";

import { TestAccountService } from "../services/TestAccountService.ts";

/**
 * Signs a test account in, registered by
 * `$realm({ features: { testAccounts: true } })` only.
 *
 * - `GET ?ticket=`: a signed link. 404 for any ticket that does not verify. A
 *   valid one also passes the site gate.
 * - `POST`: an account of `TEST_ACCOUNTS`, by its id. A POST, so a link signs
 *   nobody in; from this site's own page, so a form another site submits does
 *   not either; and straight to a loopback address.
 *
 * Both answer a redirect to an in-app path. The ticket leaves the URL at once
 * and is never sent on as a referrer.
 */
export class TestAccountController {
  protected readonly accounts = $inject(TestAccountService);
  protected readonly gate = $inject(ServerSiteGateProvider);

  public readonly ticket = $route({
    method: "GET",
    path: alephaServerAuthRoutes.testAccount,
    silent: true,
    schema: {
      query: z.object({ ticket: z.string().max(8_000).optional() }),
    },
    handler: async ({ query, reply, cookies }) => {
      this.conceal(reply);
      const ticket = await this.accounts.spend(query.ticket ?? "");
      await this.accounts.signIn(ticket.account, cookies);
      await this.gate.pass(reply);
      reply.redirect(safeRedirectPath(ticket.redirect), 302);
    },
  });

  public readonly pick = $route({
    method: "POST",
    path: alephaServerAuthRoutes.testAccount,
    silent: true,
    schema: {
      body: z.object({
        account: z.text(),
        redirect: z.text({ size: "long" }).optional(),
      }),
    },
    handler: async (request) => {
      const { body, reply, cookies, headers } = request;
      this.conceal(reply);
      // The gate lets this path through for the tickets' sake.
      if (this.gate.enabled && !(await this.gate.hasPassed(request))) {
        throw new NotFoundError("Not found");
      }
      const from = headers.origin ?? headers.referer ?? "";
      if (!URL.canParse(from) || new URL(from).host !== request.url.host) {
        throw new ForbiddenError("A test account is picked from this site.");
      }
      await this.accounts.signIn(
        this.accounts.pick(body.account, headers),
        cookies,
      );
      reply.redirect(safeRedirectPath(body.redirect), 303);
    },
  });

  protected conceal(reply: {
    setHeader(name: string, value: string): unknown;
  }) {
    reply.setHeader("cache-control", "no-store");
    reply.setHeader("referrer-policy", "no-referrer");
  }
}
