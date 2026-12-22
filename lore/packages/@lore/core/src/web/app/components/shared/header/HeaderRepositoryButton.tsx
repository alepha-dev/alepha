import { Button, Tooltip, TooltipContent, TooltipTrigger } from "@alepha/ui";
import { useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import type { ReactElement } from "react";

import { repositoryWebUrl } from "../../../../../api/schemas/repositoryForge.ts";
import { currentProjectAtom } from "../../../atoms/currentProjectAtom.ts";
import { GitLogo, type GitLogoProps } from "./GitLogo.tsx";

export { GitLogo, type GitLogoProps };

/**
 * The project header's way to the repository (#Q4794): a git logo that opens
 * the project's repository in a new tab, between search and the bell.
 *
 * Drawn only when the project names a repository whose page Lore can tell
 * (`repositoryWebUrl`: any `http(s)` URL, or GitHub's ssh form), and never
 * off-project: like the search button, it returns `null` there, which is
 * what makes it safe inside `HeaderActions`. Not on a phone (#Q6112).
 */
const HeaderRepositoryButton = (): ReactElement | null => {
  const { tr } = useI18n();
  const [project] = useStore(currentProjectAtom);
  const href =
    project?.id === undefined
      ? undefined
      : repositoryWebUrl(project.repositoryUrl, project.repositoryProvider);

  if (!href) {
    return null;
  }

  const label = tr("header.actions.repository");
  const external = project?.repositoryProvider !== "lore";

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="minimal"
            size="icon"
            nativeButton={false}
            className="max-md:hidden"
            aria-label={label}
            data-testid={HeaderRepositoryButton.TEST_ID}
            render={
              <a
                href={href}
                {...(external
                  ? { target: "_blank", rel: "noopener noreferrer" }
                  : {})}
              />
            }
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
