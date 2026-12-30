import type { DocNode } from "../config/docs.ts";

// =============================================================================
// TYPES
// =============================================================================

export interface SearchableDoc {
  name: string;
  href: string;
  /**
   * A static file such as `llms.txt`: the browser opens it, not the router.
   */
  asset?: boolean;
  keywords: string[];
  keywordsJoined: string;
}

// =============================================================================
// HELPERS
// =============================================================================

/**
 * Flatten the doc tree to get all docs with hrefs
 */
export const flattenTree = (nodes: DocNode[]): SearchableDoc[] => {
  const result: SearchableDoc[] = [];
  for (const node of nodes) {
    if (node.href) {
      result.push({
        name: node.name,
        href: node.href,
        ...(node.asset ? { asset: true } : {}),
        keywords: node.keywords || [],
        keywordsJoined: (node.keywords || []).join(" "),
      });
    }
    if (node.children) {
      result.push(...flattenTree(node.children));
    }
  }
  return result;
};
