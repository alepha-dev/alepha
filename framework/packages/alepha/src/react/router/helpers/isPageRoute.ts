import type { BrowserRoute } from "../providers/ReactBrowserRouterProvider.ts";

/**
 * Whether a matched browser route carries a page.
 */
export const isPageRoute = (it: any): it is BrowserRoute => {
  return (
    it &&
    typeof it === "object" &&
    typeof it.path === "string" &&
    typeof it.page === "object"
  );
};
