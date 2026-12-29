import { $inject, Alepha } from "alepha";

import type { FeedbackSource } from "../schemas/feedbackSourceSchema.ts";

/**
 * The page a feedback came from, named so that the reports of one page add up
 * (#Q5976): `/orders/1234/edit` and `/orders/77/edit` are both `orders/:id`.
 *
 * On this very instance the first segment is a project, which every page has,
 * so it is dropped: `/acme/quests/12` is `quests`, and a settings page keeps
 * its tab, `settings/areas`, or `settings/work/board` under Quests, whose
 * tabs share that first segment.
 *
 * ⚠️ The path is the embedding page's own word, so anything: the answer is
 * plain text, capped, and never a link.
 */
export class FeedbackPageName {
  protected readonly alepha = $inject(Alepha);

  /**
   * Empty for a feedback sent from no page.
   */
  of(source: FeedbackSource | undefined): string {
    if (!source?.hostPath) {
      return "";
    }
    const segments = (source.hostPath.split(/[?#]/)[0] ?? "")
      .split("/")
      .filter(Boolean)
      .map((segment) => (this.isId(segment) ? ":id" : segment));
    if (segments.length === 0) {
      return "/";
    }
    if (!this.isOwn(source.hostUrl)) {
      return segments.slice(0, 2).join("/").slice(0, 100);
    }
    const [, page, tab, subtab] = segments;
    if (!page) {
      return ":project";
    }
    if (page !== "settings" || !tab) {
      return page.slice(0, 100);
    }
    return [page, tab, ...(tab === "work" && subtab ? [subtab] : [])]
      .join("/")
      .slice(0, 100);
  }

  protected isOwn(url: string): boolean {
    const own = String(this.alepha.env.PUBLIC_URL ?? "");
    return (
      !!own &&
      URL.canParse(own) &&
      URL.canParse(url) &&
      new URL(own).host === new URL(url).host
    );
  }

  protected isId(segment: string): boolean {
    return (
      /^\d+$/.test(segment) ||
      /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(segment) ||
      /^[0-9a-f]{16,}$/i.test(segment)
    );
  }
}
