import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  useClipboard,
} from "@alepha/ui";
import { formatReference, PublicUrl } from "@lore/core/web";
import { useInject } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useRouter } from "alepha/react/router";
import { Check, ChevronDown, Copy } from "lucide-react";
import type { ReactElement } from "react";

import { folioCopyForms, folioPath } from "./folioPath.ts";

export interface FolioPathButtonProps {
  projectSlug: string;
  /**
   * The directories the folio is in, the root's first.
   */
  directories: { name: string }[];
  title: string;
  /**
   * Absent for a folio that is not saved yet: it has no number, so there is
   * nothing to copy.
   */
  shortId?: number;
}

/**
 * Where the open folio is, as one control that copies it for an agent
 * (#Q5963): the path and its number. The chevron offers the other forms.
 */
const FolioPathButton = (props: FolioPathButtonProps): ReactElement => {
  const { tr } = useI18n();
  const router = useRouter();
  const publicUrl = useInject(PublicUrl);
  const { copy, copied } = useClipboard({
    errorMessage: tr("folios.path.failed"),
  });
  const { shortId } = props;

  const label = (
    <span className="flex min-w-0 items-baseline gap-1.5">
      {props.directories.length > 0 && (
        <span className="text-muted-foreground hidden min-w-0 shrink truncate font-normal sm:inline">
          {props.directories.map((d) => d.name).join(" / ")} /
        </span>
      )}
      <span className="min-w-0 truncate font-medium">{props.title}</span>
      {shortId !== undefined && (
        <span className="text-muted-foreground flex-none font-mono text-xs font-normal">
          {formatReference("folio", shortId)}
        </span>
      )}
    </span>
  );

  if (shortId === undefined) {
    return (
      <div
        data-slot="folio-path"
        className="flex min-w-0 items-center px-1.5 text-[13px]"
      >
        {label}
      </div>
    );
  }

  const forms = () =>
    folioCopyForms({
      projectSlug: props.projectSlug,
      path: folioPath(props.projectSlug, props.directories, props.title),
      shortId,
      url: publicUrl.of(
        router.path("projectFoliosFolio", {
          params: { projectSlug: props.projectSlug, shortId },
        }),
      ),
    });

  return (
    <div
      data-slot="folio-path"
      className="border-border bg-card flex h-[30px] min-w-0 items-center rounded-lg border"
    >
      <Button
        type="button"
        variant="minimal"
        size="sm"
        className="min-w-0 shrink justify-start gap-2 rounded-r-none px-2.5 text-[13px]"
        aria-label={tr("folios.path.copy")}
        title={tr("folios.path.copy")}
        onClick={() => void copy(forms()[0].value)}
      >
        {label}
        {copied ? (
          <Check className="text-primary size-3.5 flex-none" />
        ) : (
          <Copy className="text-muted-foreground size-3.5 flex-none" />
        )}
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              type="button"
              variant="minimal"
              size="icon-sm"
              className="text-muted-foreground border-border h-full w-6 flex-none rounded-l-none border-l"
              aria-label={tr("folios.path.more")}
              title={tr("folios.path.more")}
            />
          }
        >
          <ChevronDown className="size-3.5" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-[430px] max-w-full">
          {forms().map((form) => (
            <DropdownMenuItem
              key={form.id}
              onClick={() =>
                void copy(form.value, {
                  copiedMessage: tr("folios.path.copied"),
                })
              }
            >
              <span className="w-24 flex-none">{tr(form.labelKey)}</span>
              <span className="text-muted-foreground min-w-0 truncate font-mono text-xs">
                {form.value}
              </span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
};

export default FolioPathButton;
