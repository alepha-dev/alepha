import { Button, TimeAgo } from "@alepha/ui";
import { type I18n, InspectorSection, OutboundLink } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { X } from "lucide-react";

import type { CodeVendoredSource } from "../../../../../../api/schemas/codeVendoredSourceSchema.ts";
import CodeIconButton from "../parts/CodeIconButton.tsx";
import {
  codeVendoredName,
  codeVendoredPoint,
  isVendoredBehind,
} from "./codeVendoredSource.ts";
import CodeVendoredVersion from "./CodeVendoredVersion.tsx";
import { useCodeDependencyQuest } from "./useCodeDependencyQuest.ts";

export interface CodeVendoredPanelProps {
  vendored: CodeVendoredSource;
  onClose: () => void;
}

/**
 * The vendored source beside the list: what it follows, the packages it
 * covers, and the commits or the releases it missed.
 */
const CodeVendoredPanel = (props: CodeVendoredPanelProps) => {
  const { tr } = useI18n<I18n, "en">();
  const { vendored } = props;
  const { remote, tag, branch, current, commits, missed } = vendored;
  const name = codeVendoredName(vendored);
  const createQuest = useCodeDependencyQuest();
  const behind = isVendoredBehind(vendored);
  const older = vendored.missedTotal - missed.length;

  return (
    <>
      <header className="flex h-11 shrink-0 items-center gap-2 border-b ps-[19px] pe-2">
        <h2 className="min-w-0 flex-1 truncate text-[13px] font-medium">
          {tr("code.dependencies.vendored", { args: [name] })}
        </h2>
        <CodeIconButton
          icon={X}
          label={tr("code.pane.close")}
          onClick={props.onClose}
        />
      </header>
      <div
        role="region"
        aria-label={name}
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scroll region must take focus for the keyboard to scroll it (WCAG 2.1.1)
        tabIndex={0}
        className="focus-visible:ring-ring/50 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pt-4 pb-6 text-[13px] outline-none focus-visible:ring-[3px] focus-visible:ring-inset"
      >
        <dl className="grid grid-cols-[96px_minmax(0,1fr)] items-center gap-y-2 px-[19px]">
          {tag && (
            <>
              <dt className="text-muted-foreground">
                {tr("code.dependencies.vendored.follows")}
              </dt>
              <dd className="truncate">
                <span className="font-mono text-xs">{tag}</span>
                {tag === "latest" && (
                  <span className="text-muted-foreground font-mono text-xs">
                    {" "}
                    ({branch})
                  </span>
                )}
              </dd>
            </>
          )}
          {current && (
            <>
              <dt className="text-muted-foreground">
                {tr("code.dependencies.current")}
              </dt>
              <dd className="truncate font-mono text-xs">
                {codeVendoredPoint(current)}
              </dd>
            </>
          )}
          <dt className="text-muted-foreground">
            {tr("code.dependencies.latest")}
          </dt>
          <dd className="truncate">
            {vendored.unknown ? (
              tr(`code.dependencies.vendored.unknown.${vendored.unknown}`)
            ) : (
              <CodeVendoredVersion vendored={vendored} />
            )}
          </dd>
          {behind && (
            <>
              <dt className="text-muted-foreground">
                {tr("code.dependencies.behindFor")}
              </dt>
              <dd className="truncate">
                {commits === 1
                  ? tr("code.compare.ahead.one")
                  : tr("code.compare.ahead", { args: [String(commits)] })}
              </dd>
            </>
          )}
          {remote && (
            <>
              <dt className="text-muted-foreground">
                {tr("code.dependencies.repository")}
              </dt>
              <dd className="truncate">
                <OutboundLink href={remote} className="hover:underline">
                  {remote.replace("https://github.com/", "")}
                </OutboundLink>
              </dd>
            </>
          )}
          {vendored.checkedAt && (
            <>
              <dt className="text-muted-foreground">
                {tr("code.dependencies.checked")}
              </dt>
              <dd className="truncate">
                <TimeAgo value={vendored.checkedAt} />
              </dd>
            </>
          )}
        </dl>
        {behind && createQuest && (
          <div className="px-[19px]">
            <Button
              size="sm"
              variant="outlined"
              className="w-full"
              data-testid="code-dependency-quest"
              onClick={() => createQuest([], vendored)}
            >
              {tr("code.dependencies.createQuest")}
            </Button>
          </div>
        )}
        {vendored.packages.length > 0 && (
          <InspectorSection
            separator
            title={tr("code.dependencies.vendored.packages")}
          >
            <ul>
              {vendored.packages.map((it) => (
                <li key={it} className="truncate py-1">
                  {it}
                </li>
              ))}
            </ul>
          </InspectorSection>
        )}
        {missed.length > 0 && (
          <InspectorSection
            separator
            title={
              tag === "latest"
                ? tr("code.dependencies.vendored.missed")
                : tr("code.dependencies.releases")
            }
          >
            <ul data-testid="code-vendored-missed">
              {missed.map((it) => (
                <li
                  key={it.version ?? it.commit}
                  className="flex h-[30px] items-center justify-between gap-2"
                >
                  {it.version ? (
                    <OutboundLink
                      href={`${remote}/releases/tag/${it.version}`}
                      className="font-mono text-xs hover:underline"
                    >
                      {it.version}
                    </OutboundLink>
                  ) : (
                    <OutboundLink
                      href={`${remote}/commit/${it.commit}`}
                      className="min-w-0 truncate hover:underline"
                    >
                      {it.subject || it.commit.slice(0, 7)}
                    </OutboundLink>
                  )}
                  <TimeAgo
                    compact
                    value={it.at}
                    className="text-muted-foreground shrink-0 text-xs"
                  />
                </li>
              ))}
            </ul>
            {older > 0 && (
              <p className="text-muted-foreground text-xs">
                {tr("code.dependencies.older", { args: [String(older)] })}
              </p>
            )}
          </InspectorSection>
        )}
      </div>
    </>
  );
};

export default CodeVendoredPanel;
