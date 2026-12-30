import { Button, TimeAgo } from "@alepha/ui";
import {
  currentProjectAtom,
  type I18n,
  InspectorSection,
  OutboundLink,
  projectCreateOpenAtom,
  ProjectShellRegistry,
} from "@lore/core/web";
import {
  useAlepha,
  useClient,
  useInject,
  useQuery,
  useStore,
} from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";
import { X } from "lucide-react";

import type { CodeDependencyController } from "../../../../../../api/controllers/CodeDependencyController.ts";
import type { CodeDependencyResource } from "../../../../../../api/schemas/codeDependencySchema.ts";
import { codeHref } from "../codeHref.ts";
import CodeIconButton from "../parts/CodeIconButton.tsx";
import { codeDependencyDraft } from "./codeDependencyDraft.ts";
import { isDependencyBehind } from "./codeDependencyGroups.ts";
import CodeDependencyVersion from "./CodeDependencyVersion.tsx";

export interface CodeDependencyPanelProps {
  projectId: number;
  projectSlug: string;
  branch: string;
  dependency: CodeDependencyResource;
  onClose: () => void;
}

/**
 * One package beside the list: its versions, who asks for it and how, and
 * the releases it missed.
 */
const CodeDependencyPanel = (props: CodeDependencyPanelProps) => {
  const { tr } = useI18n<I18n, "en">();
  const { dependency } = props;
  const { name, installed, latest } = dependency;
  const api = useClient<CodeDependencyController>();
  const alepha = useAlepha();
  const shell = useInject(ProjectShellRegistry);
  const [project] = useStore(currentProjectAtom);
  const behind = isDependencyBehind(dependency);
  const quest =
    behind &&
    project &&
    shell
      .offeredCreates(project, { get: (atom) => alepha.store.get(atom) })
      .some((it) => it.key === "quest");
  const { data } = useQuery(
    {
      enabled: behind,
      key: [
        "code-dependency-releases",
        props.projectId,
        name,
        installed,
        latest,
      ],
      handler: async () =>
        api.getCodeDependencyReleases({
          params: { projectId: props.projectId },
          query: { name, installed },
        }),
    },
    [props.projectId, name, installed, latest],
  );
  const onNpm = !dependency.unknown || dependency.unknown === "unanswered";
  const releases = behind ? (data?.releases ?? []) : [];
  const older = (data?.total ?? 0) - releases.length;

  return (
    <>
      <header className="flex h-11 shrink-0 items-center gap-2 border-b ps-[19px] pe-2">
        <h2 className="min-w-0 flex-1 truncate text-[13px] font-medium">
          {onNpm ? (
            <OutboundLink href={`${NPM}/${name}`} className="hover:underline">
              {name}
            </OutboundLink>
          ) : (
            name
          )}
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
          <dt className="text-muted-foreground">
            {tr("code.dependencies.installed")}
          </dt>
          <dd className="truncate font-mono text-xs">{installed}</dd>
          <dt className="text-muted-foreground">
            {tr("code.dependencies.latest")}
          </dt>
          <dd className="truncate">
            {latest ? (
              <CodeDependencyVersion
                installed={installed}
                latest={latest}
                update={dependency.update}
              />
            ) : (
              dependency.unknown &&
              tr(`code.dependencies.unknown.${dependency.unknown}`)
            )}
          </dd>
        </dl>
        {quest && (
          <div className="px-[19px]">
            <Button
              size="sm"
              variant="outlined"
              className="w-full"
              data-testid="code-dependency-quest"
              onClick={() =>
                alepha.store.set(projectCreateOpenAtom, {
                  key: "quest",
                  draft: codeDependencyDraft(dependency),
                })
              }
            >
              {tr("code.dependencies.createQuest")}
            </Button>
          </div>
        )}
        <InspectorSection separator title={tr("code.dependencies.usedIn")}>
          {dependency.usedIn.map((use, i) => (
            <div
              // One manifest may ask for a version twice, under an alias.
              key={i}
              className="flex flex-col py-1"
            >
              <Link
                href={codeHref(
                  "blob",
                  props.projectSlug,
                  props.branch,
                  use.manifest,
                )}
                className="truncate hover:underline"
              >
                {use.manifest}
              </Link>
              <span className="text-muted-foreground flex flex-wrap gap-x-2 text-xs">
                <span className="font-mono">{use.range}</span>
                {use.dev && <span>{tr("code.dependencies.dev")}</span>}
                {use.pinnedBy && (
                  <span>
                    {tr(`code.dependencies.pinnedBy.${use.pinnedBy}`)}
                  </span>
                )}
              </span>
            </div>
          ))}
        </InspectorSection>
        {releases.length > 0 && (
          <InspectorSection separator title={tr("code.dependencies.releases")}>
            <ul data-testid="code-dependency-releases">
              {releases.map((it) => (
                <li
                  key={it.version}
                  className="flex h-[30px] items-center justify-between gap-2"
                >
                  <OutboundLink
                    href={`${NPM}/${name}/v/${it.version}`}
                    className="font-mono text-xs hover:underline"
                  >
                    {it.version}
                  </OutboundLink>
                  <TimeAgo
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

export default CodeDependencyPanel;

const NPM = "https://www.npmjs.com/package";
