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
  codeDependencyKey,
  codeDependencyKinds,
  codeDependencyLatest,
  codeDependencyManifests,
  codeDependencyNpmUrl,
  codeDependencyPrefix,
  codeDependencyRank,
  isDependencyBehind,
} from "./codeDependencyList.ts";
import CodeDependencyVersion from "./CodeDependencyVersion.tsx";
import { useCodeDependencyQuest } from "./useCodeDependencyQuest.ts";

export interface CodeDependencyTableProps {
  dependencies: CodeDependencies;
  /**
   * The key of the package the details pane shows.
   */
  selected: string | undefined;
  onSelect: (key: string) => void;
  onCheck: () => void;
}

/**
 * Every direct dependency on one flat list, read like
 * `yarn upgrade-interactive` (#Q6657): what is asked for, the newest version
 * its range accepts, and the newest one when the range leaves it out.
 */
const CodeDependencyTable = (props: CodeDependencyTableProps) => {
  const { tr } = useI18n<I18n, "en">();
  const { packages, manager, lockfile, commitSha, checkedAt, checking } =
    props.dependencies;
  const createQuest = useCodeDependencyQuest();
  const clipboard = useClipboard({
    copiedMessage: tr("code.dependencies.command.copied"),
    errorMessage: true,
  });
  const kindLabel = (kind: CodeDependencyKind) =>
    tr(`code.dependencies.kind.${kind}`);
  const count = (kind: CodeDependencyKind) =>
    packages.filter((it) => codeDependencyKinds(it).includes(kind)).length;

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
            run: createQuest,
          },
        ]
      : []),
    ...(manager
      ? [
          {
            label: tr("code.dependencies.command"),
            icon: Copy,
            run: (chosen: CodeDependencyResource[]) =>
              void clipboard.copy(codeDependencyCommand(manager, chosen)),
          },
        ]
      : []),
  ];

  return (
    <DataTable<CodeDependencyResource, typeof fields>
      flat
      thin
      pagination={false}
      keyboard
      hideActionsMenu
      className="min-h-0 flex-1"
      persistenceKey="code.dependencies"
      // Another repository has other manifests.
      persist={{ filters: false }}
      data={packages}
      rowKey={codeDependencyKey}
      filter={(it, filters) => {
        const search = filters?.search?.trim().toLowerCase();
        return (
          (!search || it.name.toLowerCase().includes(search)) &&
          (!filters?.update?.length ||
            codeDependencyKinds(it).some((kind) =>
              filters.update!.includes(kind),
            )) &&
          (!filters?.manifest?.length ||
            it.usedIn.some((use) =>
              filters.manifest!.includes(use.manifest),
            )) &&
          (!filters?.type || (filters.type === "dev") === isDev(it))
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
              count: packages.filter(isDependencyBehind).length,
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
      isRowSelectable={isDependencyBehind}
      bulkActions={actions.map(({ label, icon, run }) => ({
        label,
        icon,
        onClick: (chosen, ctx) => {
          run(chosen);
          ctx.clearSelection();
        },
      }))}
      rowActions={(it) => {
        const npm = codeDependencyNpmUrl(it);
        return [
          ...(isDependencyBehind(it)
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
      onRowClick={(it) => props.onSelect(codeDependencyKey(it))}
      isRowActive={(it) => codeDependencyKey(it) === props.selected}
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
          cell: (it, context) => (
            <span className="font-medium">
              <Highlight text={it.name} query={context?.search} />
            </span>
          ),
        },
        current: {
          label: tr("code.dependencies.current"),
          className: "w-32",
          cell: (it) => (
            <span className="text-muted-foreground font-mono">
              {codeDependencyPrefix(it)}
              {it.installed}
            </span>
          ),
        },
        range: {
          label: tr("code.dependencies.range"),
          hint: tr("code.dependencies.range.hint"),
          className: "w-32",
          sortable: true,
          sortValue: (it) =>
            codeDependencyRank(codeDependencyInRange(it)?.version),
          cell: (it) => {
            const target = codeDependencyInRange(it);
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
          sortValue: (it) =>
            codeDependencyRank(codeDependencyLatest(it)?.version),
          cell: (it) => {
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
          sortValue: (it) =>
            it.behindSince ? -Date.parse(it.behindSince) : undefined,
          priority: 4,
          cell: (it) =>
            it.behindSince && (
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
          cell: (it) =>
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
          cell: (it) => {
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
          cell: (it) => (
            <span className="text-muted-foreground">{it.repository}</span>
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
