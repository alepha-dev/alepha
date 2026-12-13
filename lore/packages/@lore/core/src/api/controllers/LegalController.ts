import { $inject, z } from "alepha";
import { $action, NotFoundError } from "alepha/server";

import { legalPageSchema } from "../schemas/legalPageSchema.ts";
import { LegalPages } from "../services/LegalPages.ts";

/**
 * The instance's legal pages, read by anybody (#Q5022).
 *
 * The admin parameter API needs `admin:parameter:read`, and these pages are
 * read by a visitor who has no account yet, so they get their own anonymous
 * reads: which pages exist, for the links, and one page's Markdown.
 */
export class LegalController {
  protected readonly url = "/legal";
  protected readonly group = "legal";
  protected readonly pages = $inject(LegalPages);

  /**
   * Which pages the admin has written, so the footers and the sign-up line
   * link only to those.
   */
  public readonly getLegalPages = $action({
    method: "GET",
    path: this.url,
    group: this.group,
    description: "List which legal pages this instance publishes",
    schema: {
      response: z.object({
        notice: z.boolean(),
        privacy: z.boolean(),
        terms: z.boolean(),
      }),
    },
    handler: async () => this.pages.published(),
  });

  /**
   * One page's Markdown. A page the admin left empty is not found, so its
   * route answers the not-found page rather than an empty one.
   */
  public readonly getLegalPage = $action({
    method: "GET",
    path: `${this.url}/:page`,
    group: this.group,
    description: "Read one legal page of this instance, in Markdown",
    schema: {
      params: z.object({ page: legalPageSchema }),
      response: z.object({ content: z.string() }),
    },
    handler: async ({ params }) => {
      const content = await this.pages.page(params.page);
      if (!content) {
        throw new NotFoundError("Legal page not found");
      }
      return { content };
    },
  });
}
