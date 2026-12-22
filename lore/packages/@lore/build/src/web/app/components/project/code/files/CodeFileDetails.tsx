import { cn, formatBytes, PaneTabs, TimeAgo } from "@alepha/ui";
import {
  currentProjectAtom,
  type I18n,
  InspectorSection,
} from "@lore/core/web";
import type { Infer } from "alepha";
import { useClient, useQuery, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";
import {
  Heading,
  type LucideIcon,
  SquareFunction,
  Type,
  Variable,
} from "lucide-react";
import { useMemo, useState } from "react";

import type { CodeBrowserController } from "../../../../../../api/controllers/CodeBrowserController.ts";
import type { codeBlameSchema } from "../../../../../../api/schemas/codeBlameSchema.ts";
import type { codeFileSchema } from "../../../../../../api/schemas/codeFileSchema.ts";
import { codeHref } from "../codeHref.ts";
import CodeAuthor from "../parts/CodeAuthor.tsx";
import CodeQuestStatus from "../parts/CodeQuestStatus.tsx";
import CodeTypeTag from "../parts/CodeTypeTag.tsx";
import { commitSubject } from "../parts/commitSubject.ts";
import { type CodeOutlineKind, codeOutline } from "./codeOutline.ts";
import { questShares } from "./questShares.ts";
import { useCodePane } from "./useCodePane.ts";

export interface CodeFileDetailsProps {
  file: Infer<typeof codeFileSchema>;
  blame?: Infer<typeof codeBlameSchema>;
  focusQuest?: number;
  onFocus: (quest: number | undefined) => void;
  onLine: (line: number) => void;
}

/**
 * Beside a file: the quests its lines were written for, by how much of it
 * each one holds, its commits, and its outline. Picking a quest keeps its
 * lines lit in the viewer.
 */
const CodeFileDetails = (props: CodeFileDetailsProps) => {
  const { tr, l } = useI18n<I18n, "en">();
  const api = useClient<CodeBrowserController>();
  const [project] = useStore(currentProjectAtom);
  const pane = useCodePane("details");
  const [tab, setTab] = useState<"history" | "outline">("history");
  const { file, blame } = props;
  const { path } = file;
  const { sha } = file.revision;
  const { data: log } = useQuery(
    {
      enabled: Boolean(project),
      key: ["code-log", project?.id, sha, path],
      handler: async () =>
        api.getCodeLog({
          params: { projectId: project!.id },
          query: { ref: sha, path, limit: SHOWN },
        }),
      onError: () => {},
    },
    [project?.id, sha, path],
  );
  const { data: since } = useQuery(
    {
      enabled: Boolean(project),
      key: ["code-since-tag", project?.id, sha],
      handler: async () =>
        api.getCodeSinceTag({
          params: { projectId: project!.id },
          query: { ref: sha },
        }),
      onError: () => {},
    },
    [project?.id, sha],
  );
  const shares = useMemo(() => questShares(blame), [blame]);
  const outline = useMemo(
    () => codeOutline(path, file.text ?? ""),
    [path, file.text],
  );
  const lines = useMemo(
    () => (file.text ? file.text.replace(/\n$/, "").split("\n").length : 0),
    [file.text],
  );
  if (!project) return null;
  const commits = log?.path === path ? log.commits : [];
  // A commit made after the tag's own cannot be in it.
  const taggedAt = since?.tag?.commit?.committedAt;

  return (
    <aside
      aria-label={tr("code.file.details")}
      data-testid="code-file-details"
      className={cn(
        "bg-background flex w-[300px] shrink-0 flex-col border-s",
        "max-[1199px]:absolute max-[1199px]:inset-y-0 max-[1199px]:end-0 max-[1199px]:top-11 max-[1199px]:z-10 max-[1199px]:shadow-xl",
        !pane.column && "min-[1200px]:hidden",
        !pane.drawer && "max-[1199px]:hidden",
      )}
    >
      <PaneTabs
        aria-label={tr("code.file.details")}
        value={tab}
        onChange={setTab}
        tabs={[
          { id: "history", label: tr("code.file.history") },
          { id: "outline", label: tr("code.file.outline") },
        ]}
        trailing={
          <span className="text-muted-foreground pe-2 text-[11px] whitespace-nowrap tabular-nums">
            {file.status === "ok"
              ? tr("code.file.extent", {
                  args: [l(lines), formatBytes(file.size)],
                })
              : formatBytes(file.size)}
          </span>
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto pt-4 pb-6">
        {tab === "history" ? (
          <div className="flex flex-col gap-4">
            {shares.quests.length > 0 && (
              <InspectorSection title={tr("code.file.quests")}>
                <ul className="-mx-2">
                  {shares.quests.slice(0, 7).map(({ quest, lines: held }) => {
                    const focused = props.focusQuest === quest.number;
                    const share = (held / shares.total) * 100;
                    return (
                      <li key={quest.number}>
                        <button
                          type="button"
                          aria-pressed={focused}
                          data-testid="code-quest-share"
                          onClick={() =>
                            props.onFocus(focused ? undefined : quest.number)
                          }
                          className={cn(
                            "hover:bg-hover-weak flex w-full flex-col gap-1.5 rounded-lg px-2 py-1.5 text-start",
                            focused && "bg-hover",
                          )}
                        >
                          <span className="flex w-full items-center gap-2 text-[13px]">
                            <CodeQuestStatus status={quest.status} />
                            <span className="min-w-0 flex-1 truncate">
                              {quest.title}
                            </span>
                            <span className="text-muted-foreground text-[11px]">
                              #Q{quest.number}
                            </span>
                          </span>
                          <span className="flex w-full items-center gap-2 ps-[22px]">
                            <span className="bg-border h-1 flex-1 overflow-hidden rounded-full">
                              <span
                                className="bg-primary block h-full rounded-full"
                                style={{ width: `${Math.max(2, share)}%` }}
                              />
                            </span>
                            <span className="text-muted-foreground w-7 text-end text-[11px] tabular-nums">
                              {share < 1 ? "<1" : Math.round(share)}%
                            </span>
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </InspectorSection>
            )}
            <InspectorSection
              separator={shares.quests.length > 0}
              title={tr("code.tab.commits")}
              action={
                log?.more && (
                  <Link
                    href={codeHref(
                      "commits",
                      project.slug,
                      file.revision.name,
                      path,
                    )}
                    data-testid="code-history"
                    className="text-muted-foreground hover:text-foreground text-xs"
                  >
                    {tr("code.file.allCommits")}
                  </Link>
                )
              }
            >
              <ol className="-mx-2">
                {commits.map((commit) => {
                  const subject = commitSubject(commit.subject);
                  const [quest] = commit.quests;
                  return (
                    <li key={commit.sha}>
                      <Link
                        href={`/${project.slug}/code/commit/${commit.sha}`}
                        className="hover:bg-hover-weak flex w-full flex-col gap-1 rounded-lg px-2 py-1.5"
                      >
                        <span className="line-clamp-2 text-[13px] leading-[18px]">
                          {subject.text}
                        </span>
                        <span className="text-muted-foreground flex w-full items-center gap-2 text-[11px]">
                          <CodeAuthor commit={commit} className="size-3.5" />
                          <CodeTypeTag
                            type={subject.type}
                            className="text-[11px]"
                          />
                          {quest && <span>#Q{quest.number}</span>}
                          {taggedAt !== undefined &&
                            commit.committedAt > taggedAt && (
                              <span className="text-primary truncate">
                                {tr("code.commit.unreleased")}
                              </span>
                            )}
                          <TimeAgo
                            compact
                            value={commit.committedAt * 1000}
                            className="ms-auto tabular-nums"
                          />
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ol>
              {log?.indexing && (
                <p className="text-muted-foreground text-xs">
                  {tr("code.repo.indexing")}
                </p>
              )}
            </InspectorSection>
          </div>
        ) : outline.length === 0 ? (
          <p className="text-muted-foreground px-[19px] text-[13px]">
            {tr("code.file.noOutline")}
          </p>
        ) : (
          <ul className="px-2">
            {outline.map((item) => {
              const { icon: Icon, hue } = KIND[item.kind];
              return (
                <li key={`${item.line}:${item.name}`}>
                  <button
                    type="button"
                    data-testid="code-outline-item"
                    onClick={() => props.onLine(item.line)}
                    className="hover:bg-hover-weak flex h-7 w-full items-center gap-2 rounded-md pe-2 text-[13px]"
                    style={{ paddingInlineStart: 8 + item.depth * 16 }}
                  >
                    <Icon
                      aria-hidden
                      className="size-3.5 shrink-0"
                      style={{ color: `var(--fi-${hue})` }}
                    />
                    <span className="min-w-0 truncate">{item.name}</span>
                    <span className="text-muted-foreground ms-auto font-mono text-[11px]">
                      {item.line}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </aside>
  );
};

export default CodeFileDetails;

/**
 * The commits listed here; the rest are on the file's history page.
 */
const SHOWN = 14;

const KIND: Record<CodeOutlineKind, { icon: LucideIcon; hue: string }> = {
  function: { icon: SquareFunction, hue: "violet" },
  type: { icon: Type, hue: "cyan" },
  value: { icon: Variable, hue: "blue" },
  heading: { icon: Heading, hue: "slate" },
};
