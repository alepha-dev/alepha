import { Button, cn, Segmented, Skeleton, Switch } from "@alepha/ui";
import {
  CodeDelta,
  codeHref,
  CodeIconButton,
  CodePatch,
  codeQuote,
  CodeViewer,
  FileIcon,
  useCodeBlame,
} from "@lore/build/web";
import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";
import { ArrowLeft, Bot, FolderGit2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import type { SessionCode } from "./useSessionCode.ts";
import { useSessionFile } from "./useSessionFile.ts";
import type { SessionFiles, SessionFileShown } from "./useSessionFiles.ts";

export interface SessionFilePaneProps {
  code: SessionCode;
  files: SessionFiles;
  shown: SessionFileShown;
  /**
   * The bot is at work: it can be followed.
   */
  live: boolean;
  /**
   * Quotes lines of the file into the message box.
   */
  onQuote?: (text: string) => void;
}

/**
 * A file the bot read or edited, beside the conversation (#Q6154): what it
 * changed or the whole file, in the viewer of the Code pages, with the files
 * opened in the session as tabs at its foot.
 */
const SessionFilePane = (props: SessionFilePaneProps) => {
  const { tr } = useI18n();
  const { code, files, shown } = props;
  const { path } = shown;
  const file = useSessionFile(code, path, files.steps);
  const blame = useCodeBlame(
    code.projectId,
    file.sha && shown.view === "file" ? { sha: file.sha, path } : undefined,
  );
  const [selected, setSelected] = useState<[number, number] | undefined>();
  const [opened, setOpened] = useState<number | undefined>();
  if (opened !== shown.seq) {
    setOpened(shown.seq);
    setSelected(shown.line ? [shown.line, shown.line] : undefined);
  }
  // The tab shown stays in sight as the bot opens others.
  const tabs = useRef<HTMLDivElement>(null);
  useEffect(() => {
    tabs.current
      ?.querySelector('[aria-pressed="true"]')
      ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [path]);

  const name = path.slice(path.lastIndexOf("/") + 1);
  const { patch, text } = file;
  const view = patch ? shown.view : "file";
  const note = file.status
    ? tr(`assistant.file.${file.status}`)
    : view === "diff"
      ? patch?.hunks?.length
        ? undefined
        : tr("assistant.file.noChange")
      : text === undefined
        ? tr("assistant.file.absent")
        : undefined;

  return (
    <div
      data-testid="session-file-pane"
      className="bg-background flex h-full min-h-0 min-w-0 flex-col"
    >
      <header className="flex h-11 shrink-0 items-center gap-1.5 border-b px-2">
        <CodeIconButton
          icon={ArrowLeft}
          label={tr("assistant.file.back")}
          onClick={files.back}
          data-testid="session-file-back"
        />
        <FileIcon path={path} />
        <span
          title={path}
          data-testid="session-file-title"
          className="min-w-0 truncate text-[13px] font-medium"
        >
          {name}
        </span>
        {patch && (
          <CodeDelta
            additions={patch.additions ?? 0}
            deletions={patch.deletions ?? 0}
            className="ms-1"
          />
        )}
        <div className="ms-auto flex shrink-0 items-center gap-1">
          {patch && (
            <Segmented
              size="sm"
              tone="neutral"
              value={view}
              onChange={(next) =>
                files.setView(next === "diff" ? "diff" : "file")
              }
              options={[
                { value: "diff", label: tr("assistant.file.diff") },
                { value: "file", label: tr("assistant.file.file") },
              ]}
            />
          )}
          {file.ref && (
            <Button
              size="icon-sm"
              variant="minimal"
              className="text-muted-foreground"
              nativeButton={false}
              data-testid="session-file-code"
              render={
                <Link
                  href={codeHref("blob", code.projectSlug, file.ref, path)}
                  aria-label={tr("assistant.file.code")}
                  title={tr("assistant.file.code")}
                />
              }
            >
              <FolderGit2 />
            </Button>
          )}
        </div>
      </header>
      {file.failed ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-[13px]">
          {tr("assistant.file.failed")}
          <Button size="sm" variant="outlined" onClick={file.retry}>
            {tr("assistant.file.retry")}
          </Button>
        </div>
      ) : file.loading ? (
        <div aria-busy className="flex flex-1 flex-col gap-2 p-4 ps-12">
          {[58, 34, 66, 47, 72].map((it) => (
            <Skeleton key={it} className="h-3" style={{ width: `${it}%` }} />
          ))}
        </div>
      ) : note ? (
        <p className="text-muted-foreground flex-1 p-4 text-[13px]">{note}</p>
      ) : view === "diff" && patch ? (
        <div
          key={path}
          role="region"
          aria-label={path}
          // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scroll region must take focus for the keyboard to scroll it (WCAG 2.1.1)
          tabIndex={0}
          data-testid="session-file-diff"
          className="focus-visible:ring-ring/50 min-h-0 flex-1 overflow-y-auto outline-none focus-visible:ring-[3px] focus-visible:ring-inset"
        >
          <CodePatch projectId={code.projectId} file={patch} split={false} />
        </div>
      ) : (
        <CodeViewer
          key={path}
          path={path}
          text={text ?? ""}
          projectSlug={code.projectSlug}
          density="panel"
          blame={blame}
          selected={selected}
          onSelect={setSelected}
          askLabel={tr("assistant.file.ask")}
          onAsk={
            props.onQuote &&
            ((range) => {
              props.onQuote?.(codeQuote({ path, text: text ?? "", range }));
              setSelected(undefined);
            })
          }
        />
      )}
      <footer className="flex h-10 shrink-0 items-center gap-1 border-t px-2">
        <div
          ref={tabs}
          role="group"
          aria-label={tr("assistant.file.tabs")}
          className="flex min-w-0 flex-1 [scrollbar-width:none] gap-0.5 overflow-x-auto"
        >
          {files.tabs.map((it) => (
            <Button
              key={it}
              size="sm"
              variant="minimal"
              title={it}
              aria-pressed={it === path}
              data-testid="session-file-tab"
              className={cn(
                "shrink-0 px-2 font-normal",
                it === path ? "bg-hover" : "text-muted-foreground",
              )}
              onClick={() => files.open(it)}
            >
              <FileIcon path={it} />
              {it.slice(it.lastIndexOf("/") + 1)}
            </Button>
          ))}
        </div>
        {props.live && (
          <label className="flex shrink-0 items-center gap-2 pe-1 text-xs">
            <Bot aria-hidden className="size-3.5 text-[var(--fi-violet)]" />
            {tr("assistant.file.follow")}
            <Switch
              checked={files.follow}
              onCheckedChange={files.setFollow}
              aria-label={tr("assistant.file.follow.label")}
              data-testid="session-file-follow"
            />
          </label>
        )}
      </footer>
    </div>
  );
};

export default SessionFilePane;
