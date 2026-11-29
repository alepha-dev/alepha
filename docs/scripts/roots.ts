import { join, resolve } from "node:path";

/**
 * Where each product's documentation is read from.
 *
 * The site lives in `docs/`, beside the three products it documents
 * (`framework/`, `lore/`, `bay/`). alepha.dev documents `main`: every section
 * reads the working tree, in a deploy as in `yarn dev`.
 */
export class DocsRoots {
  /**
   * The repository root, one level above this app.
   */
  public static readonly repo = resolve(import.meta.dirname, "../..");

  /**
   * The framework working tree.
   */
  public static readonly framework = join(DocsRoots.repo, "framework");

  /**
   * Lore's working tree.
   */
  public static readonly lore = join(DocsRoots.repo, "lore");

  /**
   * Bay's working tree.
   */
  public static readonly bay = join(DocsRoots.repo, "bay");
}
