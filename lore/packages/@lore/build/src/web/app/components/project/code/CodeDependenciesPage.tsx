import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  useToast,
} from "@alepha/ui";
import {
  currentProjectAtom,
  type I18n,
  LoreEmptyState,
  PinnedPromptsButton,
} from "@lore/core/web";
import { useAction, useClient, useQuery, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { RefreshCw, Search } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import type { CodeDependencyController } from "../../../../../api/controllers/CodeDependencyController.ts";
import { currentCodeRepoAtom } from "../../../atoms/currentCodeRepoAtom.ts";
import {
  codeDependencyGroups,
  codeDependencyKey,
  codeDependencyWorkspaces,
  isDependencyBehind,
} from "./dependencies/codeDependencyGroups.ts";
import CodeDependencyPanel from "./dependencies/CodeDependencyPanel.tsx";
import CodeDependencySection from "./dependencies/CodeDependencySection.tsx";
import CodeDependencySummary from "./dependencies/CodeDependencySummary.tsx";
import CodeWorkspaceFilter from "./dependencies/CodeWorkspaceFilter.tsx";
import CodePane from "./files/CodePane.tsx";
import { useCodePane } from "./files/useCodePane.ts";
import CodeIconButton from "./parts/CodeIconButton.tsx";

/**
 * What the repository depends on and how far each package is behind npm
 * (#E270), as the last check found it. The page follows a check that is on
 * its way until it ends.
 */
const CodeDependenciesPage = () => {
  const { tr } = useI18n<I18n, "en">();
  const toaster = useToast();
  const api = useClient<CodeDependencyController>();
  const pane = useCodePane("details");
  const [project] = useStore(currentProjectAtom);
  const [detail, setDetail] = useStore(currentCodeRepoAtom);
  const [search, setSearch] = useState("");
  const [chosen, setWorkspace] = useState<string | undefined>();
  const [selected, setSelected] = useState<string | undefined>();
  const [polling, setPolling] = useState(false);
  const params = { projectId: project?.id ?? 0 };
  const key = ["code-dependencies", project?.id];
  const { data } = useQuery(
    {
      enabled: Boolean(project && detail),
      key,
      runEvery: polling ? [3, "seconds"] : undefined,
      handler: async () => {
        const next = await api.getCodeDependencies({ params });
        setPolling(next.checking);
        return next;
      },
    },
    [project?.id],
  );
  const check = useAction<[], void>(
    {
      invalidates: [key],
      handler: async () => {
        const { requested } = await api.checkCodeDependencies({ params });
        if (!requested) toaster.info(tr("code.dependencies.check.recent"));
      },
    },
    [api, project?.id],
  );
  const packages = data?.packages ?? NONE;
  const behind = packages.filter(isDependencyBehind).length;
  const checking = data?.checking ?? false;
  const state = data?.state;

  // The tab's count was read when the Code pages opened: a check that ends
  // under the reader's eyes moves it too.
  useEffect(() => {
    if (!detail || !state || checking) return;
    const known = detail.dependencies;
    if (!known || (known.state === state && known.behind === behind)) return;
    setDetail({ ...detail, dependencies: { state, behind } });
  }, [detail, state, behind, checking, setDetail]);

  const workspaces = useMemo(
    () => codeDependencyWorkspaces(packages),
    [packages],
  );
  // One a check no longer finds filters nothing.
  const workspace = workspaces.some((it) => it.path === chosen)
    ? chosen
    : undefined;
  const groups = useMemo(
    () => codeDependencyGroups(packages, search, workspace),
    [packages, search, workspace],
  );
  if (!project || !detail) return null;
  const dependency = packages.find((it) => codeDependencyKey(it) === selected);
  const select = (next: string) => {
    if (next === selected && (pane.drawer || pane.column)) {
      setSelected(undefined);
      pane.close();
      return;
    }
    setSelected(next);
    pane.open();
  };
  const listed = state === "ok" && packages.length > 0;

  return (
    <div
      className="relative flex min-h-0 flex-1"
      data-testid="code-dependencies"
    >
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-11 shrink-0 items-center gap-2 border-b px-3">
          <InputGroup className="h-7 w-[220px] min-w-24 shrink">
            <InputGroupAddon>
              <Search className="size-3.5" />
            </InputGroupAddon>
            <InputGroupInput
              aria-label={tr("code.dependencies.find")}
              placeholder={tr("code.dependencies.find")}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              className="text-[13px]"
            />
          </InputGroup>
          {workspaces.length > 1 && (
            <CodeWorkspaceFilter
              workspaces={workspaces}
              behind={behind}
              value={workspace}
              onChange={setWorkspace}
            />
          )}
          <div className="ms-auto flex shrink-0 items-center gap-1">
            <CodeIconButton
              icon={RefreshCw}
              label={tr("code.dependencies.check")}
              onClick={() => {
                if (!check.loading) void check.run();
              }}
              className={checking ? "[&_svg]:animate-spin" : undefined}
              data-testid="code-dependencies-check"
            />
            <PinnedPromptsButton page="dependencies" size="icon-sm" />
          </div>
        </div>
        {data && listed && <CodeDependencySummary dependencies={data} />}
        <div
          role="region"
          aria-label={tr("code.tab.dependencies")}
          // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scroll region must take focus for the keyboard to scroll it (WCAG 2.1.1)
          tabIndex={0}
          className="focus-visible:ring-ring/50 min-h-0 flex-1 overflow-y-auto pb-16 outline-none focus-visible:ring-[3px] focus-visible:ring-inset"
        >
          {state && !listed && (
            <LoreEmptyState
              mood={MOODS[state] ?? "calm"}
              title={tr(`code.dependencies.state.${state}`)}
            />
          )}
          {listed && groups.length === 0 && (
            <LoreEmptyState mood="calm" title={tr("code.dependencies.none")} />
          )}
          {listed && groups.length > 0 && (
            <div
              aria-hidden
              className="text-muted-foreground flex h-8 items-end gap-3 px-5 pb-1 text-[11px] max-sm:hidden"
            >
              <span className="flex-1" />
              <span className="w-44 max-lg:hidden">
                {tr("code.dependencies.usedIn")}
              </span>
              <span className="w-24">{tr("code.dependencies.installed")}</span>
              <span className="w-24">{tr("code.dependencies.latest")}</span>
              <span className="w-14 text-end">
                {tr("code.dependencies.behindFor")}
              </span>
            </div>
          )}
          {listed &&
            groups.map((group) => (
              <CodeDependencySection
                key={group.key}
                group={group}
                forceOpen={search.trim() !== ""}
                selected={selected}
                onSelect={select}
              />
            ))}
        </div>
      </div>
      {dependency && (
        <CodePane
          pane="details"
          label={dependency.name}
          width={300}
          data-testid="code-dependency-panel"
        >
          <CodeDependencyPanel
            projectId={project.id}
            projectSlug={project.slug}
            branch={detail.repository.defaultBranch}
            dependency={dependency}
            onClose={() => {
              setSelected(undefined);
              pane.close();
            }}
          />
        </CodePane>
      )}
    </div>
  );
};

export default CodeDependenciesPage;

const NONE: never[] = [];

/**
 * How the companion takes each state without a list.
 */
const MOODS: Partial<Record<string, "seeking" | "asleep" | "glitch">> = {
  pending: "seeking",
  "no-lockfile": "asleep",
  "no-manifest": "asleep",
  unreadable: "glitch",
  "too-large": "glitch",
};
