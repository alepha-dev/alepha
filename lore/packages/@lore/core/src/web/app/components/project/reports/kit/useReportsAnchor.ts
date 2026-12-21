import { useRouter } from "alepha/react/router";

/**
 * The `<a>` props of a page of this project, whichever module it is of, so a
 * middle click and "copy link" work on every row of a report.
 */
export const useReportsAnchor = () => {
  // Untyped on purpose: a row opens a page of whichever module drew it.
  const router = useRouter<any>();
  return (link: ReportsLink) =>
    router.anchor(link.route, {
      params: {
        projectSlug: router.state.params.projectSlug,
        ...link.params,
      },
      query: link.query,
    });
};

export interface ReportsLink {
  route: string;
  /**
   * Beside `projectSlug`, which is the current project's.
   */
  params?: Record<string, string>;
  query?: Record<string, string>;
}
