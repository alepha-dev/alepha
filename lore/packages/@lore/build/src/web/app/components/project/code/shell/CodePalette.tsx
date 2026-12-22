import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@alepha/ui/command";
import type { I18n } from "@lore/core/web";
import type { Infer } from "alepha";
import { useClient, useQuery } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useRouter } from "alepha/react/router";
import { Grid3x2 } from "lucide-react";
import { useMemo, useState } from "react";

import type { CodeBrowserController } from "../../../../../../api/controllers/CodeBrowserController.ts";
import type { codeQuestRefSchema } from "../../../../../../api/schemas/codeQuestRefSchema.ts";
import { codeHref, dirnameOf } from "../codeHref.ts";
import FileIcon from "../icons/FileIcon.tsx";
import { rankCodePaths } from "./rankCodePaths.ts";

export interface CodePaletteProps {
  projectId: number;
  projectSlug: string;
  branch: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

type Item =
  | { key: string; kind: "file"; path: string }
  | {
      key: string;
      kind: "quest";
      quest: Infer<typeof codeQuestRefSchema>;
      sha: string;
    };

interface Group {
  [key: string]: unknown;
  key: string;
  heading: string;
  items: Item[];
}

/**
 * Go to a file of the default branch by any letters of its path, or to a
 * quest's last commit by its number or its title. Empty, it offers what
 * changed last.
 */
const CodePalette = (props: CodePaletteProps) => {
  const { tr } = useI18n<I18n, "en">();
  const api = useClient<CodeBrowserController>();
  const router = useRouter();
  const [query, setQuery] = useState("");
  const { open, projectId, branch } = props;
  const params = { projectId };
  const { data: paths } = useQuery(
    {
      enabled: open,
      key: ["code-paths", projectId, branch],
      handler: async () => api.getCodePaths({ params, query: {} }),
      onError: () => {},
    },
    [open, projectId, branch],
  );
  const { data: log } = useQuery(
    {
      enabled: open,
      key: ["code-palette-log", projectId, branch],
      handler: async () => api.getCodeLog({ params, query: { limit: 100 } }),
      onError: () => {},
    },
    [open, projectId, branch],
  );
  const quests = useMemo(() => {
    const seen = new Map<number, Item & { kind: "quest" }>();
    for (const commit of log?.commits ?? []) {
      for (const quest of commit.quests) {
        if (seen.has(quest.number)) continue;
        seen.set(quest.number, {
          key: `#Q${quest.number}`,
          kind: "quest",
          quest,
          sha: commit.sha,
        });
      }
    }
    return [...seen.values()];
  }, [log]);
  const groups = useMemo((): Group[] => {
    const typed = query.trim().toLowerCase();
    const files = !typed
      ? (paths?.recent ?? []).slice(0, 7)
      : typed.startsWith("#")
        ? []
        : rankCodePaths(paths?.paths ?? [], typed, 9);
    const found = quests.filter(
      (it) =>
        !typed ||
        `${it.key} #${it.quest.number} ${it.quest.title}`
          .toLowerCase()
          .includes(typed),
    );
    return [
      {
        key: "files",
        heading: typed ? tr("code.tab.files") : tr("code.palette.recent"),
        items: files.map((path) => ({
          key: path,
          kind: "file" as const,
          path,
        })),
      },
      {
        key: "quests",
        heading: tr("code.palette.quests"),
        items: found.slice(0, typed.startsWith("#") ? 9 : 4),
      },
    ].filter((it) => it.items.length > 0);
  }, [query, paths, quests, tr]);

  const pick = (item: Item) => {
    props.onOpenChange(false);
    void router.push(
      item.kind === "file"
        ? codeHref("blob", props.projectSlug, branch, item.path)
        : `/${props.projectSlug}/code/commit/${item.sha}`,
    );
  };

  return (
    <CommandDialog
      open={open}
      onOpenChange={(next) => {
        setQuery("");
        props.onOpenChange(next);
      }}
      title={tr("code.palette.title")}
      description={tr("code.palette.description")}
      className="sm:max-w-xl"
    >
      {/* `mode="none"`: ranked here, a file's name before its folders. */}
      <Command<Item>
        items={groups}
        mode="none"
        value={query}
        onValueChange={setQuery}
      >
        <CommandInput placeholder={tr("code.palette.placeholder")} />
        <CommandEmpty>
          {paths && query.trim() ? tr("code.palette.empty") : null}
        </CommandEmpty>
        <CommandList className="max-h-[420px]">
          {(group: Group) => (
            <CommandGroup
              key={group.key}
              heading={group.heading}
              items={group.items}
            >
              {(item: Item) => (
                <CommandItem
                  key={item.key}
                  value={item}
                  data-testid="code-palette-item"
                  onClick={() => pick(item)}
                >
                  {item.kind === "file" ? (
                    <>
                      <FileIcon path={item.path} />
                      <span className="shrink-0 font-medium">
                        {item.path.slice(item.path.lastIndexOf("/") + 1)}
                      </span>
                      <span className="text-muted-foreground min-w-0 truncate text-xs">
                        {dirnameOf(item.path)}
                      </span>
                    </>
                  ) : (
                    <>
                      <Grid3x2 className="!text-[var(--fi-indigo)]" />
                      <span className="text-muted-foreground tabular-nums">
                        {item.key}
                      </span>
                      <span className="min-w-0 truncate">
                        {item.quest.title}
                      </span>
                    </>
                  )}
                </CommandItem>
              )}
            </CommandGroup>
          )}
        </CommandList>
      </Command>
    </CommandDialog>
  );
};

export default CodePalette;
