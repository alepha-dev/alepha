import { Button, Tooltip, TooltipContent, TooltipTrigger } from "@alepha/ui";
import { useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import type { ReactElement, SVGProps } from "react";

import { repositoryWebUrl } from "../../../../../api/schemas/repositoryForge.ts";
import { currentProjectAtom } from "../../../atoms/currentProjectAtom.ts";
import type { I18n } from "../../../services/I18n.ts";

/**
 * Git's own logo mark, in one colour (`currentColor`), so it takes the
 * cluster's foreground like the lucide glyphs beside it. Git's, not
 * GitHub's: the repository may live on any forge (#Q4794).
 */
export const GitLogo = (props: SVGProps<SVGSVGElement>) => (
  <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" {...props}>
    <path d="M23.546 10.93L13.067.452c-.604-.603-1.582-.603-2.188 0L8.708 2.627l2.76 2.76c.645-.215 1.379-.07 1.889.441.516.515.658 1.258.438 1.9l2.658 2.66c.645-.223 1.387-.078 1.9.435.721.72.721 1.884 0 2.604-.719.719-1.881.719-2.6 0-.539-.541-.674-1.337-.404-1.996L12.86 8.955v6.525c.176.086.342.203.488.348.713.721.713 1.883 0 2.6-.719.721-1.889.721-2.609 0-.719-.719-.719-1.879 0-2.598.182-.18.387-.316.605-.406V8.835c-.217-.091-.424-.222-.6-.401-.545-.545-.676-1.342-.396-2.009L7.636 3.7.45 10.881c-.6.605-.6 1.584 0 2.189l10.48 10.477c.604.604 1.582.604 2.186 0l10.43-10.43c.605-.603.605-1.582 0-2.187" />
  </svg>
);

/**
 * The project header's way to the repository (#Q4794): a git logo that opens
 * the project's repository in a new tab, between search and the bell.
 *
 * Drawn only when the project names a repository whose page Lore can tell
 * (`repositoryWebUrl`: any `http(s)` URL, or GitHub's ssh form), and never
 * off-project: like the search button, it returns `null` there, which is
 * what makes it safe inside `HeaderActions`.
 */
const HeaderRepositoryButton = (): ReactElement | null => {
  const { tr } = useI18n<I18n, "en">();
  const [project] = useStore(currentProjectAtom);
  const href =
    project?.id === undefined
      ? undefined
      : repositoryWebUrl(project.repositoryUrl);

  if (!href) {
    return null;
  }

  const label = tr("header.actions.repository");

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="minimal"
            size="icon"
            nativeButton={false}
            aria-label={label}
            data-testid={HeaderRepositoryButton.TEST_ID}
            render={<a href={href} target="_blank" rel="noopener noreferrer" />}
          />
        }
      >
        <GitLogo className="size-4 shrink-0" />
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
};

HeaderRepositoryButton.TEST_ID = "header-repository";

export default HeaderRepositoryButton;
