import { Highlight, TimeAgo, useClipboard } from "@alepha/ui";
import { DataTable, type DataTableFilterFields } from "@alepha/ui/table";
import { type I18n, PinnedPromptsButton } from "@lore/core/web";
import { z } from "alepha";
import { useI18n } from "alepha/react/i18n";
import {
  ArrowUpToLine,
  Check,
  CircleHelp,
  Copy,
  ExternalLink,
  FileJson,
  MoveUp,
  Package,
  Plus,
  RefreshCw,
  Shapes,
} from "lucide-react";

import type { CodeDependencies } from "../../../../../../api/schemas/codeDependenciesSchema.ts";
import type { CodeDependencyResource } from "../../../../../../api/schemas/codeDependencySchema.ts";
import { codeDependencyCommand } from "./codeDependencyCommand.ts";
import {
  CODE_DEPENDENCY_KINDS,
  type CodeDependencyKind,
  codeDependencyInRange,
  codeDependencyLatest,
  codeDependencyManifests,
  codeDependencyNpmUrl,
  codeDependencyPrefix,
  codeDependencyRank,
} from "./codeDependencyList.ts";
import {
  codeDependencyPicked,
  type CodeDependencyRow,
  codeDependencyRowKinds,
  codeDependencyRows,
  isRowBehind,
} from "./codeDependencyRow.ts";
import CodeDependencyVersion from "./CodeDependencyVersion.tsx";
import { codeVendoredPoint, isVendoredBehind } from "./codeVendoredSource.ts";
import CodeVendoredVersion from "./CodeVendoredVersion.tsx";
import { useCodeDependencyQuest } from "./useCodeDependencyQuest.ts";

export interface CodeDependencyTableProps {
  dependencies: CodeDependencies;
  /**
   * The key of the line the details pane shows.
   */
  selected: string | undefined;
  onSelect: (key: string) => void;
  onCheck: () => void;
}

/**
 * Every direct dependency on one flat list, read like
 * `yarn upgrade-interactive` (#Q6657): what is asked for, the newest version
 * its range accepts, and the newest one when the range leaves it out. The
 * source the repository vendors is a line of it (#Q6829), first while it is
 * behind.
 */
const CodeDependencyTable = (props: CodeDependencyTableProps) => {
  const { tr } = useI18n<I18n, "en">();
  const { packages, manager, lockfile, commitSha, checkedAt, checking } =
    props.dependencies;
  const rows = codeDependencyRows(props.dependencies);
  const createQuest = useCodeDependencyQuest();
  const clipboard = useClipboard({
    copiedMessage: tr("code.dependencies.command.copied"),
    errorMessage: true,
  });
  const kindLabel = (kind: CodeDependencyKind) =>
    tr(`code.dependencies.kind.${kind}`);
  const shownName = (it: CodeDependencyRow) =>
    it.vendored
      ? tr("code.dependencies.vendored", { args: [it.name] })
      : it.name;
  const count = (kind: CodeDependencyKind) =>
    rows.filter((it) => codeDependencyRowKinds(it).includes(kind)).length;

  const fields = {
    search: {
      preset: "search",
      placeholder: tr("code.dependencies.find"),
      keepOnPreset: true,
    },
    update: {
      schema: z.array(z.enum(CODE_DEPENDENCY_KINDS)),
      label: tr("code.dependencies.update"),
      icon: MoveUp,
      optionLabel: kindLabel,
    },
    manifest: {
      schema: z.array(z.string()),
      label: "package.json",
      icon: FileJson,
      column: "usedIn",
      keepOnPreset: true,
      items: codeDependencyManifests(packages).map((value) => ({
        value,
        label: value,
      })),
    },
    type: {
      schema: z.enum(["prod", "dev"]),
      label: tr("code.dependencies.type"),
      icon: Shapes,
      column: "type",
      keepOnPreset: true,
      optionLabel: (type: "prod" | "dev") =>
        tr(`code.dependencies.type.${type}`),
    },
  } satisfies DataTableFilterFields;

  const unchecked = count("unknown");
  const actions = [
    ...(createQuest
      ? [
          {
            label: tr("code.dependencies.createQuest"),
            icon: Plus,
            run: (chosen: CodeDependencyRow[]) => {
              const picked = codeDependencyPicked(chosen);
              createQuest(picked.packages, picked.vendored);
            },
          },
        ]
      : []),
    ...(manager
      ? [
          {
            label: tr("code.dependencies.command"),
            icon: Copy,
            run: (chosen: CodeDependencyRow[]) => {
              const picked = codeDependencyPicked(chosen);
              void clipboard.copy(
                codeDependencyCommand(manager, picked.packages, {
                  vendors: props.dependencies.vendored !== undefined,
                  sync: picked.vendored !== undefined,
                }),
              );
            },
          },
        ]
      : []),
  ];

  return (
    <DataTable<CodeDependencyRow, typeof fields>
      flat
      thin
      pagination={false}
      keyboard
      hideActionsMenu
      className="min-h-0 flex-1"
      persistenceKey="code.dependencies"
      // Another repository has other manifests.
      persist={{ filters: false }}
      data={rows}
      rowKey={(it) => it.key}
      filter={(it, filters) => {
        const search = filters?.search?.trim().toLowerCase();
        return (
          (!search || shownName(it).toLowerCase().includes(search)) &&
          (!filters?.update?.length ||
            codeDependencyRowKinds(it).some((kind) =>
              filters.update!.includes(kind),
            )) &&
          (!filters?.manifest?.length ||
            Boolean(
              it.dependency?.usedIn.some((use) =>
                filters.manifest!.includes(use.manifest),
              ),
            )) &&
          (!filters?.type ||
            (it.dependency !== undefined &&
              (filters.type === "dev") === isDev(it.dependency)))
        );
      }}
      defaultSort={{ field: "name", direction: "asc" }}
      filters={{
        fields,
        presets: {
          items: [
            {
              key: "behind",
              label: tr("code.dependencies.behind"),
              icon: Package,
              count: rows.filter(isRowBehind).length,
              values: { update: ["range", "latest"] },
            },
            {
              key: "range",
              label: kindLabel("range"),
              icon: MoveUp,
              count: count("range"),
              values: { update: ["range"] },
            },
            {
              key: "latest",
              label: kindLabel("latest"),
              icon: ArrowUpToLine,
              count: count("latest"),
              values: { update: ["latest"] },
            },
            {
              key: "same",
              label: kindLabel("same"),
              icon: Check,
              group: "rest",
              count: count("same"),
              values: { update: ["same"] },
            },
            ...(unchecked > 0
              ? [
                  {
                    key: "unknown",
                    label: kindLabel("unknown"),
                    icon: CircleHelp,
                    group: "rest",
                    count: unchecked,
                    values: { update: ["unknown" as const] },
                  },
                ]
              : []),
          ],
        },
      }}
      isRowSelectable={isRowBehind}
      bulkActions={actions.map(({ label, icon, run }) => ({
        label,
        icon,
        onClick: (chosen, ctx) => {
          run(chosen);
          ctx.clearSelection();
        },
      }))}
      rowActions={(it) => {
        const npm = it.dependency && codeDependencyNpmUrl(it.dependency);
        return [
          ...(isRowBehind(it)
            ? actions.map(({ label, icon, run }) => ({
                label,
                icon,
                onClick: () => run([it]),
              }))
            : []),
          ...(npm
            ? [
                {
                  label: tr("code.dependencies.npm"),
                  icon: ExternalLink,
                  onClick: () => {
                    window.open(npm, "_blank", "noopener,noreferrer");
                  },
                },
              ]
            : []),
        ];
      }}
      onRowClick={(it) => props.onSelect(it.key)}
      isRowActive={(it) => it.key === props.selected}
      noMatchState={{ title: tr("code.dependencies.none"), description: "" }}
      toolbar={<PinnedPromptsButton page="dependencies" size="icon-lg" />}
      actions={[
        {
          label: tr("code.dependencies.check"),
          icon: RefreshCw,
          onClick: props.onCheck,
          iconClassName: checking ? "animate-spin" : undefined,
        },
      ]}
      help={
        <div data-testid="code-dependencies-help">
          <p className="font-medium">
            {checking
              ? tr("code.dependencies.checking")
              : checkedAt && (
                  <>
                    {tr("code.dependencies.checked")}{" "}
                    <TimeAgo value={checkedAt} />
                  </>
                )}
          </p>
          {lockfile && commitSha && (
            <p className="text-muted-foreground">
              {tr("code.dependencies.source", {
                args: [lockfile, commitSha.slice(0, 7)],
              })}
            </p>
          )}
        </div>
      }
      columns={{
        name: {
          label: tr("code.dependencies.package"),
          sortable: true,
          mobile: "title",
          // A space comes before every name.
          sortValue: (it) =>
            it.vendored && isRowBehind(it) ? ` ${it.name}` : it.name,
          cell: (it, context) => (
            <span className="font-medium">
              <Highlight text={shownName(it)} query={context?.search} />
            </span>
          ),
        },
        current: {
          label: tr("code.dependencies.current"),
          className: "w-32",
          cell: (it) => (
            <span className="text-muted-foreground font-mono">
              {it.vendored ? (
                it.vendored.current && codeVendoredPoint(it.vendored.current)
              ) : (
                <>
                  {codeDependencyPrefix(it.dependency)}
                  {it.dependency.installed}
                </>
              )}
            </span>
          ),
        },
        range: {
          label: tr("code.dependencies.range"),
          hint: tr("code.dependencies.range.hint"),
          className: "w-32",
          sortable: true,
          sortValue: ({ dependency }) =>
            dependency &&
            codeDependencyRank(codeDependencyInRange(dependency)?.version),
          cell: ({ dependency: it }) => {
            const target = it && codeDependencyInRange(it);
            return (
              target && (
                <CodeDependencyVersion
                  installed={it.installed}
                  target={target}
                  prefix={codeDependencyPrefix(it)}
                />
              )
            );
          },
        },
        latest: {
          label: tr("code.dependencies.latest"),
          hint: tr("code.dependencies.latest.hint"),
          className: "w-32",
          sortable: true,
          sortValue: ({ dependency }) =>
            dependency &&
            codeDependencyRank(codeDependencyLatest(dependency)?.version),
          cell: ({ dependency: it, vendored }) => {
            if (vendored) {
              return vendored.unknown ? (
                <span className="text-muted-foreground">
                  {tr(`code.dependencies.vendored.unknown.${vendored.unknown}`)}
                </span>
              ) : (
                <CodeVendoredVersion vendored={vendored} />
              );
            }
            const target = codeDependencyLatest(it);
            if (target) {
              return (
                <CodeDependencyVersion
                  installed={it.installed}
                  target={target}
                  prefix={codeDependencyPrefix(it)}
                />
              );
            }
            return (
              it.unknown && (
                <span className="text-muted-foreground">
                  {tr(`code.dependencies.unknown.${it.unknown}`)}
                </span>
              )
            );
          },
        },
        behindSince: {
          label: tr("code.dependencies.behindFor"),
          className: "w-28",
          sortable: true,
          // The longest behind has the oldest date.
          sortValue: ({ dependency, vendored }) => {
            const since = (vendored ?? dependency)?.behindSince;
            return since ? -Date.parse(since) : undefined;
          },
          priority: 4,
          cell: ({ dependency: it, vendored }) =>
            vendored
              ? isVendoredBehind(vendored) && (
                  <span className="text-muted-foreground tabular-nums">
                    {vendored.commits === 1
                      ? tr("code.compare.ahead.one")
                      : tr("code.compare.ahead", {
                          args: [String(vendored.commits)],
                        })}
                  </span>
                )
              : it.behindSince && (
                  <TimeAgo
                    compact
                    value={it.behindSince}
                    className="text-muted-foreground tabular-nums"
                  />
                ),
        },
        type: {
          label: tr("code.dependencies.type"),
          className: "w-20",
          priority: 5,
          cell: ({ dependency: it }) =>
            it &&
            isDev(it) && (
              <span className="text-muted-foreground">
                {tr("code.dependencies.dev")}
              </span>
            ),
        },
        usedIn: {
          label: tr("code.dependencies.usedIn"),
          className: "w-64",
          priority: 3,
          cell: ({ dependency: it }) => {
            if (!it) return undefined;
            const [first] = codeDependencyManifests([it]);
            const more = codeDependencyManifests([it]).length - 1;
            return (
              <span className="text-muted-foreground">
                {first}
                {more > 0 && ` +${more}`}
              </span>
            );
          },
        },
        repository: {
          label: tr("code.dependencies.repository"),
          defaultHidden: true,
          cell: ({ dependency, vendored }) => (
            <span className="text-muted-foreground">
              {vendored
                ? vendored.remote?.replace("https://github.com/", "")
                : dependency.repository}
            </span>
          ),
        },
      }}
    />
  );
};

export default CodeDependencyTable;

/**
 * Only for development, in every manifest that asks for it.
 */
const isDev = (it: CodeDependencyResource): boolean =>
  it.usedIn.every((use) => use.dev);
