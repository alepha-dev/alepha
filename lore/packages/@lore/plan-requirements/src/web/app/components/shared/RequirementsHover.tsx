import { currentProjectAtom, WikiLinkHoverProvider } from "@lore/core/web";
import { useStore } from "alepha/react";
import type { ReactNode } from "react";

export interface RequirementsHoverProps {
  children: ReactNode;
  className?: string;
}

/**
 * Hover previews for every reference drawn under it (#E153): the provider
 * a folio or a quest body sits in, around a Requirements surface, so a
 * `ReferenceLink` previews like a `[[#U7]]` does.
 */
const RequirementsHover = (props: RequirementsHoverProps) => {
  const [project] = useStore(currentProjectAtom);
  // Without a project, the box is kept all the same: the caller's
  // `className` is often its scroller and its bounds (#Q4888).
  if (!project) return <div className={props.className}>{props.children}</div>;
  return (
    <WikiLinkHoverProvider
      projectId={project.id}
      projectSlug={project.slug}
      attachments={[]}
      className={props.className}
    >
      {props.children}
    </WikiLinkHoverProvider>
  );
};

export default RequirementsHover;
