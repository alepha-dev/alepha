import { z } from "alepha";
import { $parameter } from "alepha/api/parameters";

import type { LegalPageKey } from "../schemas/legalPageSchema.ts";

/**
 * The instance's legal notice, privacy policy and terms of use (#Q5022).
 *
 * Instance content, not code: whoever runs a Lore publishes these, so the
 * text is written in Admin > Parameters and never enters the repository or a
 * self-hosted image. A page left empty does not exist: no route answers it
 * and no link points to it.
 *
 * Every key is optional, and stays so: a stored parameter is revalidated
 * only when its schema hash matches (see the note on
 * `ProjectLimits.maxQualityRunsPerProject`), so a key added later would come
 * back `undefined` from an override saved before it.
 */
export class LegalPages {
  legal = $parameter({
    name: "lore.legal",
    description:
      "The instance's legal notice, privacy policy and terms of use, in Markdown. A page left empty is not published.",
    schema: z.object({
      notice: z.string().max(20_000).optional(),
      privacy: z.string().max(20_000).optional(),
      terms: z.string().max(20_000).optional(),
    }),
    default: {},
  });

  /**
   * One page's Markdown, or `undefined` when the admin left it empty
   * (blank text counts as empty).
   */
  public async page(key: LegalPageKey): Promise<string | undefined> {
    const value = (await this.legal.get())?.[key];
    return value?.trim() ? value : undefined;
  }

  /**
   * Which of the three pages are published.
   */
  public async published(): Promise<Record<LegalPageKey, boolean>> {
    const values = (await this.legal.get()) ?? {};
    return {
      notice: !!values.notice?.trim(),
      privacy: !!values.privacy?.trim(),
      terms: !!values.terms?.trim(),
    };
  }
}
