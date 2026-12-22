import { Button, cn, Skeleton } from "@alepha/ui";
import type { I18n } from "@lore/core/web";
import { useClient, useQuery } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";
import { ChevronDown, ChevronRight, FileSymlink } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import type { CodeBrowserController } from "../../../../../../api/controllers/CodeBrowserController.ts";
import { codeHref } from "../codeHref.ts";
import FileIcon from "../icons/FileIcon.tsx";
import CodeDelta from "../parts/CodeDelta.tsx";
import { whenNear } from "../parts/whenNear.ts";
import { estimateLines } from "./codeDiffView.ts";
import CodePatch from "./CodePatch.tsx";
import type { DiffFile } from "./diffFiles.ts";
import type { LoadGate } from "./loadGate.ts";

export interface CodeDiffFileViewProps {
  file: DiffFile;
  projectId: number;
  projectSlug: string;
  from?: string;
  to: string;
  split: boolean;
  gate: LoadGate;
  /**
   * What a link names in this file, a file (`src/a.ts`) or one of its lines
   * (`src/a.ts:new:12`): read at once, and scrolled to.
   */
  target?: string;
}

/**
 * One file of a diff (#Q4135): its header, then its hunks. Hunks the page
 * did not come with are read as the file nears the view (#Q6143), a
 * generated file's when it is opened.
 */
const CodeDiffFileView = (props: CodeDiffFileViewProps) => {
  const { tr } = useI18n<I18n, "en">();
  const api = useClient<CodeBrowserController>();
  const { file: initial, target } = props;
  const section = useRef<HTMLElement>(null);
  const [toggled, setToggled] = useState<boolean | undefined>();
  const open = toggled ?? (initial.status !== "collapsed" || Boolean(target));
  const missing =
    initial.status === "pending" || initial.status === "collapsed";
  const [near, setNear] = useState(false);
  const wanted = missing && open && (near || Boolean(target));
  const {
    data: loaded,
    error,
    refetch,
  } = useQuery(
    {
      enabled: wanted,
      staleTime: [1, "hour"],
      key: [
        "code-diff-file",
        props.projectId,
        props.from,
        props.to,
        initial.path,
      ],
      handler: async () =>
        props.gate(async () =>
          api.getCodeDiffFile({
            params: { projectId: props.projectId },
            query: { from: props.from, to: props.to, path: initial.path },
          }),
        ),
      onError: () => {},
    },
    [wanted, initial.path, props.from, props.to],
  );
  const file = loaded ?? initial;
  const waiting = missing && !loaded;

  useEffect(() => {
    if (!section.current || !waiting || near) return;
    return whenNear(section.current, NEAR, () => setNear(true));
  }, [waiting, near]);

  // Scrolled to once what it names is drawn.
  const ready = Boolean(target) && !waiting;
  useEffect(() => {
    if (!target) return;
    const node = document.getElementById(`diff-${target}`) ?? section.current;
    node?.scrollIntoView?.({ block: "start" });
  }, [target, ready]);

  const at = file.path.lastIndexOf("/") + 1;
  const note =
    file.status === "binary"
      ? tr("code.diff.binary")
      : file.status === "too_large"
        ? tr("code.diff.tooLarge")
        : file.status === "submodule"
          ? tr("code.diff.submodule", {
              args: [
                `${file.oldSha?.slice(0, 7) ?? "-"} → ${file.newSha?.slice(0, 7) ?? "-"}`,
              ],
            })
          : file.status === "loaded" && !file.hunks?.length
            ? tr("code.diff.noChange")
            : undefined;

  return (
    <section
      ref={section}
      id={`diff-${file.path}`}
      data-diff-path={file.path}
      data-testid="code-diff-file"
      className="border-b"
    >
      <header
        className={cn(
          "bg-background sticky top-0 z-[2] flex h-10 items-center gap-2 ps-2 pe-3",
          open && "border-b",
        )}
      >
        <Button
          size="icon-xs"
          variant="minimal"
          aria-expanded={open}
          aria-label={open ? tr("code.diff.collapse") : tr("code.diff.expand")}
          onClick={() => setToggled(!open)}
          // The chevron says it is open; most files are.
          className="aria-expanded:hover:bg-hover-weak aria-expanded:bg-transparent"
        >
          {open ? <ChevronDown /> : <ChevronRight />}
        </Button>
        <FileIcon path={file.path} />
        <span className="min-w-0 truncate text-[13px]" title={file.path}>
          {file.oldPath && (
            <span className="text-muted-foreground">{file.oldPath} → </span>
          )}
          <span className="text-muted-foreground">
            {file.path.slice(0, at)}
          </span>
          <span className="font-medium">{file.path.slice(at)}</span>
        </span>
        <CodeDelta
          additions={file.additions ?? 0}
          deletions={file.deletions ?? 0}
        />
        {file.kind !== "modified" && (
          <span className="text-muted-foreground shrink-0 text-xs">
            {tr(`code.diff.${file.kind}`)}
          </span>
        )}
        {file.oldMode && file.newMode && file.oldMode !== file.newMode && (
          <span className="text-muted-foreground shrink-0 font-mono text-[11px]">
            {file.oldMode} → {file.newMode}
          </span>
        )}
        {file.kind !== "deleted" && file.status !== "submodule" && (
          <Button
            size="icon-xs"
            variant="minimal"
            className="text-muted-foreground ms-auto"
            nativeButton={false}
            render={
              <Link
                href={codeHref("blob", props.projectSlug, props.to, file.path)}
                aria-label={tr("code.diff.open", { args: [file.path] })}
              />
            }
          >
            <FileSymlink />
          </Button>
        )}
      </header>
      {open &&
        (note ? (
          <p className="text-muted-foreground px-4 py-4 text-[13px]">{note}</p>
        ) : waiting ? (
          error ? (
            <div className="flex h-14 items-center justify-center">
              <Button
                size="xs"
                variant="outlined"
                onClick={() => void refetch()}
              >
                {tr("code.diff.load")}
              </Button>
            </div>
          ) : (
            <div
              aria-busy
              aria-label={tr("code.diff.loading")}
              className="flex flex-col gap-2 overflow-hidden py-2 ps-24 pe-6"
              style={{ height: estimateLines(initial) * LINE }}
            >
              {[52, 38, 64].map((it) => (
                <Skeleton
                  key={it}
                  className="h-3 shrink-0"
                  style={{ width: `${it}%` }}
                />
              ))}
            </div>
          )
        ) : (
          <CodePatch
            projectId={props.projectId}
            file={file}
            // A new or a deleted file has one side.
            split={
              props.split && file.kind !== "added" && file.kind !== "deleted"
            }
          />
        ))}
    </section>
  );
};

export default CodeDiffFileView;

/**
 * How far from the view a file's hunks are read, and a line's height, in
 * pixels.
 */
const NEAR = 400;
const LINE = 20;
