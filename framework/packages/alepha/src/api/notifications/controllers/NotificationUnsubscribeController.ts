import { $inject, z } from "alepha";
import { $logger } from "alepha/logger";
import { $route, escapeHtml, renderStaticPage } from "alepha/server";

import { NotificationSuppressionService } from "../services/NotificationSuppressionService.ts";
import { NotificationUnsubscribeService } from "../services/NotificationUnsubscribeService.ts";

/**
 * The page and the endpoint an unsubscribe link points at.
 *
 * **A `$route`, not an `$action`.** `$action` lives under `/api`, which mail
 * clients and one-click POSTs have no business reaching. This is a root path.
 *
 * **Unauthenticated by design.** Someone arriving from a six-month-old email
 * has no session, and the app's SPA may be behind a login they cannot pass.
 * The token is the credential, and it is the only input this controller
 * trusts: no cookie, no session, no current tenant.
 */
export class NotificationUnsubscribeController {
  protected readonly url: string = "/notifications/unsubscribe";
  protected readonly tokens = $inject(NotificationUnsubscribeService);
  protected readonly suppressions = $inject(NotificationSuppressionService);
  protected readonly log = $logger();

  public readonly confirmPage = $route({
    method: "GET",
    path: `${this.url}/:token`,
    schema: {
      params: z.object({ token: z.text() }),
    },
    handler: async ({ params, reply }) => {
      const claims = await this.tokens.verify(params.token);
      reply.headers["content-type"] = "text/html; charset=utf-8";
      if (!claims) {
        reply.status = 400;
        return this.page(
          "This link is not valid",
          "It may have been altered, or the application's signing key has changed since the message was sent.",
        );
      }

      // A GET must not change anything: mail clients and security scanners
      // both prefetch links, and a scanner that unsubscribed everyone it
      // scanned would be a very bad afternoon.
      return this.page(
        "Confirm you want to stop these emails",
        "You will keep receiving messages you need for your account, such as password resets.",
        params.token,
      );
    },
  });

  public readonly unsubscribe = $route({
    method: "POST",
    path: `${this.url}/:token`,
    rules: {
      "security.open-write": {
        enabled: false,
        reason: "RFC 8058 one-click unsubscribe authenticated by signed token",
      },
    },
    schema: {
      params: z.object({ token: z.text() }),
      // No body schema on purpose. Everything this handler needs is in the
      // token, and the callers send wildly different shapes: a mail provider
      // does RFC 8058 one-click with `List-Unsubscribe=One-Click` as a form
      // body, the confirmation page posts an empty form, and a curl does
      // neither. Declaring a schema makes the bodyless case a 400, which
      // would break the page's own button.
    },
    handler: async ({ params, reply }) => {
      const claims = await this.tokens.verify(params.token);
      reply.headers["content-type"] = "text/html; charset=utf-8";

      if (!claims) {
        reply.status = 400;
        return this.page("This link is not valid", "Nothing has been changed.");
      }

      await this.suppressions.suppress({
        contact: claims.contact,
        channel: claims.channel,
        reason: "unsubscribed",
        category: claims.category,
        source: "link",
      });

      this.log.info("Contact unsubscribed", {
        template: claims.template,
        category: claims.category,
        channel: claims.channel,
      });

      return this.page(
        "You have been unsubscribed",
        "You will not receive these messages again.",
      );
    },
  });

  /**
   * Server-rendered HTML, deliberately not a React page: the recipient has
   * no session and the app's SPA may be behind a login.
   *
   * ⚠️ **Never echo the address.** Rendering the contact would turn a leaked
   * or guessed link into a way to confirm who it belongs to.
   */
  protected page(title: string, detail: string, token?: string): string {
    const form = token
      ? `<form method="post" action="${this.url}/${escapeHtml(token)}">
<div class="row"><button class="primary" type="submit">Unsubscribe</button></div>
</form>`
      : "";

    return renderStaticPage({
      title,
      body: `<h1>${escapeHtml(title)}</h1>
<p class="sub">${escapeHtml(detail)}</p>
${form}`,
    });
  }
}
