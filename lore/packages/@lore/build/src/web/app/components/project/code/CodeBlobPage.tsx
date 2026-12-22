import {
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Segmented,
  useClipboard,
} from "@alepha/ui";
import { currentProjectAtom, type I18n } from "@lore/core/web";
import { type Infer, z } from "alepha";
import { useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useQueryParams } from "alepha/react/router";
import {
  Download,
  Ellipsis,
  FileText,
  Link2,
  PanelRight,
  ScrollText,
} from "lucide-react";
import { useEffect, useState } from "react";

import type { codeFileSchema } from "../../../../../api/schemas/codeFileSchema.ts";
import { codeHref, codeRawHref, lineHash, parseLineHash } from "./codeHref.ts";
import CodeMarkdown from "./CodeMarkdown.tsx";
import CodeFileDetails from "./files/CodeFileDetails.tsx";
import CodeFilesToolbar from "./files/CodeFilesToolbar.tsx";
import { useCodePane } from "./files/useCodePane.ts";
import FileIcon from "./icons/FileIcon.tsx";
import CodeIconButton from "./parts/CodeIconButton.tsx";
import CodeViewer from "./viewer/CodeViewer.tsx";
import { useCodeBlame } from "./viewer/useCodeBlame.ts";
import { useCodeLineActions } from "./viewer/useCodeLineActions.ts";

export interface CodeBlobPageProps {
  file: Infer<typeof codeFileSchema>;
}

/**
 * One file at a revision (#Q4134), in `CodeViewer`: its lines are selected
 * in the URL (`#L10-L20`), its blame opens in place (`?blame=true`), and
 * Markdown is rendered with a source toggle. A binary file or one over the
 * cap says so and offers the download.
 */
const CodeBlobPage = (props: CodeBlobPageProps) => {
  const { tr } = useI18n<I18n, "en">();
  const [project] = useStore(currentProjectAtom);
  const clipboard = useClipboard({
    copiedMessage: tr("code.clone.copied"),
    errorMessage: true,
  });
  const details = useCodePane("details");
  const actions = useCodeLineActions();
  const { file } = props;
  const { path } = file;
  const { sha } = file.revision;
  const markdown = /\.(md|markdown)$/i.test(path);
  const [source, setSource] = useState(false);
  const [focusQuest, setFocusQuest] = useState<number | undefined>();
  const [selected, setSelected] = useState<[number, number] | undefined>();
  const [query, setQuery] = useQueryParams(blameQuerySchema, {
    format: "querystring",
  });
  const blamed = query.blame === true;
  const blame = useCodeBlame(
    project?.id,
    file.status === "ok" ? { sha, path } : undefined,
  );
  // The page stays mounted from one file to the next, and starts over.
  const [shown, setShown] = useState(file);
  if (shown.path !== path || shown.revision.sha !== sha) {
    setShown(file);
    setFocusQuest(undefined);
    setSource(false);
    setSelected(undefined);
  }
  useEffect(() => {
    // The server never sees the hash: the lines it names are lit here.
    const read = () => setSelected(parseLineHash(window.location.hash));
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, [path, sha]);
  if (!project) return null;

  // A selected line shows the source, whatever the toggle says.
  const reading = markdown && !source && !selected;
  const writeHash = (range: [number, number] | undefined) =>
    window.history.replaceState(
      window.history.state,
      "",
      `${window.location.pathname}${window.location.search}${lineHash(range)}`,
    );
  const select = (range: [number, number] | undefined) => {
    // Clearing the lines leaves the reader on the source they were reading.
    if (selected) setSource(true);
    setSelected(range);
    writeHash(range);
  };
  const permalink = (range?: [number, number]) =>
    `${window.location.origin}${codeHref("blob", project.slug, sha, path)}${lineHash(range)}`;
  const passage = (range: [number, number]) => ({
    path,
    text: file.text ?? "",
    range,
    href: permalink(range),
  });
  const raw = codeRawHref(project.id, sha, path);
  const note =
    blamed && !reading
      ? blame?.status === "pending"
        ? tr("code.blame.pending")
        : blame?.status === "too_large"
          ? tr("code.blame.tooLarge")
          : blame?.status === "indexing"
            ? tr("code.repo.indexing")
            : blame?.status === "partial" && blame.stoppedAtSha
              ? tr("code.blame.partial", {
                  args: [blame.stoppedAtSha.slice(0, 7)],
                })
              : undefined
      : undefined;

  return (
    <>
      <div className="flex min-w-0 flex-1 flex-col" data-testid="code-blob">
        <CodeFilesToolbar
          projectSlug={project.slug}
          revision={file.revision.name}
          path={path}
        >
          {markdown && file.status === "ok" && (
            <Segmented
              size="sm"
              tone="neutral"
              value={reading ? "rendered" : "source"}
              onChange={(value) => {
                setSource(value === "source");
                if (value === "rendered") {
                  setSelected(undefined);
                  writeHash(undefined);
                }
              }}
              options={[
                { value: "rendered", label: tr("code.file.rendered") },
                { value: "source", label: tr("code.file.source") },
              ]}
            />
          )}
          {file.status === "ok" && !reading && (
            <Button
              size="sm"
              variant="minimal"
              aria-pressed={blamed}
              aria-label={tr("code.file.blame")}
              data-testid="code-blame-toggle"
              className={cn(blamed && "bg-hover text-primary")}
              onClick={() => {
                setQuery({ blame: blamed ? undefined : true });
                writeHash(selected);
              }}
            >
              <ScrollText />
              <span className="max-sm:hidden">{tr("code.file.blame")}</span>
            </Button>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  size="icon-sm"
                  variant="minimal"
                  className="text-muted-foreground"
                  aria-label={tr("code.file.more")}
                  data-testid="code-file-menu"
                />
              }
            >
              <Ellipsis />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48">
              <DropdownMenuItem
                data-testid="code-permalink"
                onClick={() => void clipboard.copy(permalink(selected))}
              >
                <Link2 />
                {tr("code.file.permalink")}
              </DropdownMenuItem>
              <DropdownMenuItem
                render={<a href={raw} target="_blank" rel="noreferrer" />}
                data-testid="code-raw"
              >
                <FileText />
                {tr("code.file.raw")}
              </DropdownMenuItem>
              <DropdownMenuItem
                render={<a href={raw} download={path.split("/").at(-1)} />}
              >
                <Download />
                {tr("code.file.download")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <CodeIconButton
            icon={PanelRight}
            label={tr("code.file.details")}
            onClick={details.toggle}
            data-testid="code-details-toggle"
          />
        </CodeFilesToolbar>
        {note && (
          <p
            className="text-muted-foreground border-b px-4 py-1.5 text-xs"
            data-testid="code-blame-note"
          >
            {note}
          </p>
        )}
        {file.status !== "ok" || file.text === undefined ? (
          <div
            className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center"
            data-testid={
              file.status === "binary" ? "code-binary" : "code-too-large"
            }
          >
            <FileIcon path={path} className="size-10" />
            <span className="text-sm font-medium">
              {path.slice(path.lastIndexOf("/") + 1)}
            </span>
            <span className="text-muted-foreground text-sm">
              {tr(
                file.status === "binary"
                  ? "code.file.binary"
                  : "code.file.tooLarge",
              )}
            </span>
            <Button
              size="sm"
              variant="outlined"
              nativeButton={false}
              render={<a href={raw} download={path.split("/").at(-1)} />}
            >
              <Download />
              {tr("code.file.download")}
            </Button>
          </div>
        ) : reading ? (
          <div
            role="region"
            aria-label={path}
            // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scroll region must take focus for the keyboard to scroll it (WCAG 2.1.1)
            tabIndex={0}
            data-testid="code-markdown"
            className="focus-visible:ring-ring/50 min-h-0 flex-1 overflow-y-auto outline-none focus-visible:ring-[3px] focus-visible:ring-inset"
          >
            <div className="mx-auto max-w-3xl px-8 py-8 max-sm:px-4">
              <CodeMarkdown
                text={file.text}
                path={path}
                projectId={project.id}
                projectSlug={project.slug}
                revision={file.revision.name}
                sha={sha}
              />
            </div>
          </div>
        ) : (
          <CodeViewer
            path={path}
            text={file.text}
            projectSlug={project.slug}
            blame={blame}
            wide={blamed}
            focusQuest={focusQuest}
            selected={selected}
            onSelect={select}
            onCopyLink={(range) => void clipboard.copy(permalink(range))}
            onAsk={actions.ask && ((range) => actions.ask?.(passage(range)))}
            onQuest={
              actions.quest && ((range) => actions.quest?.(passage(range)))
            }
          />
        )}
      </div>
      <CodeFileDetails
        file={file}
        blame={blame}
        focusQuest={focusQuest}
        onFocus={(quest) => {
          setFocusQuest(quest);
          if (quest !== undefined) setSource(true);
        }}
        onLine={(line) => select([line, line])}
      />
    </>
  );
};

export default CodeBlobPage;

const blameQuerySchema = z.object({ blame: z.boolean().optional() });
