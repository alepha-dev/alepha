import { useToast } from "@alepha/ui";
import {
  currentProjectAtom,
  type I18n,
  LoreEmptyState,
  PinnedPromptsButton,
} from "@lore/core/web";
import { useAction, useClient, useQuery, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";

import type { CodeDependencyController } from "../../../../../api/controllers/CodeDependencyController.ts";
import { currentCodeRepoAtom } from "../../../atoms/currentCodeRepoAtom.ts";
import CodeDependencyPanel from "./dependencies/CodeDependencyPanel.tsx";
import {
  codeDependencyRows,
  isRowBehind,
} from "./dependencies/codeDependencyRow.ts";
import CodeDependencyTable from "./dependencies/CodeDependencyTable.tsx";
import CodeVendoredPanel from "./dependencies/CodeVendoredPanel.tsx";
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
  const [selected, setSelected] = useState<string | undefined>();
  const [polling, setPolling] = useState(false);
  const params = { projectId: project?.id ?? 0 };
  const { data, refetch } = useQuery(
    {
      enabled: Boolean(project && detail),
      key: ["code-dependencies", project?.id],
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
      // Read again in place: an invalidation drops the list until the answer
      // is back, and the table with its search, filters and selection (#Q6820).
      handler: async () => {
        const { requested } = await api.checkCodeDependencies({ params });
        if (!requested) toaster.info(tr("code.dependencies.check.recent"));
        await refetch();
      },
    },
    [api, project?.id, refetch],
  );
  const rows = data ? codeDependencyRows(data) : [];
  const behind = rows.filter(isRowBehind).length;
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

  if (!project || !detail) return null;
  const row = rows.find((it) => it.key === selected);
  const close = () => {
    setSelected(undefined);
    pane.close();
  };
  const select = (next: string) => {
    if (next === selected && (pane.drawer || pane.column)) {
      close();
      return;
    }
    setSelected(next);
    pane.open();
  };
  const runCheck = () => {
    if (!check.loading) void check.run();
  };

  return (
    <div
      className="relative flex min-h-0 flex-1"
      data-testid="code-dependencies"
    >
      <div className="flex min-w-0 flex-1 flex-col">
        {data && rows.length > 0 ? (
          <>
            {/* The vendored source is read whatever became of the lockfile. */}
            {state && state !== "ok" && (
              <p
                data-testid="code-dependencies-state"
                className="text-muted-foreground shrink-0 border-b px-4 py-2 text-[13px]"
              >
                {tr(`code.dependencies.state.${state}`)}
              </p>
            )}
            <CodeDependencyTable
              dependencies={data}
              selected={selected}
              onSelect={select}
              onCheck={runCheck}
            />
          </>
        ) : (
          <>
            <div className="flex h-11 shrink-0 items-center justify-end gap-1 border-b px-3">
              <CodeIconButton
                icon={RefreshCw}
                label={tr("code.dependencies.check")}
                onClick={runCheck}
                className={checking ? "[&_svg]:animate-spin" : undefined}
              />
              <PinnedPromptsButton page="dependencies" size="icon-sm" />
            </div>
            {state && (
              <LoreEmptyState
                mood={MOODS[state] ?? "calm"}
                title={tr(`code.dependencies.state.${state}`)}
              />
            )}
          </>
        )}
      </div>
      {row && (
        <CodePane
          pane="details"
          label={row.name}
          width={300}
          data-testid="code-dependency-panel"
        >
          {row.vendored ? (
            <CodeVendoredPanel vendored={row.vendored} onClose={close} />
          ) : (
            <CodeDependencyPanel
              projectId={project.id}
              projectSlug={project.slug}
              branch={detail.repository.defaultBranch}
              dependency={row.dependency}
              onClose={close}
            />
          )}
        </CodePane>
      )}
    </div>
  );
};

export default CodeDependenciesPage;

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
