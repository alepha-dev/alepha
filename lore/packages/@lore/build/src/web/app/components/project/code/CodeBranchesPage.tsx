import {
  Button,
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  useDialog,
  useToast,
} from "@alepha/ui";
import {
  canInProject,
  currentProjectAtom,
  type I18n,
  LoreEmptyState,
} from "@lore/core/web";
import {
  useAction,
  useAlepha,
  useClient,
  useQuery,
  useStore,
} from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import {
  GitBranch,
  Grid3x2,
  Layers,
  ListChecks,
  type LucideIcon,
  PlaneLanding,
  Search,
  Star,
  Trash2,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import type { CodeBrowserController } from "../../../../../api/controllers/CodeBrowserController.ts";
import { currentCodeRepoAtom } from "../../../atoms/currentCodeRepoAtom.ts";
import {
  type CodeBranchGroupKey,
  codeBranchGroups,
} from "./branches/codeBranchGroups.ts";
import CodeBranchRow from "./branches/CodeBranchRow.tsx";

/**
 * Every branch (#Q4137, #Q6152) under what it is for: landing, an epic, a
 * quest, a run of quests. The ones whose work landed go together, after one
 * confirmation.
 */
const CodeBranchesPage = () => {
  const { tr } = useI18n<I18n, "en">();
  const dialog = useDialog();
  const toaster = useToast();
  const api = useClient<CodeBrowserController>();
  const alepha = useAlepha();
  const [project] = useStore(currentProjectAtom);
  const [detail] = useStore(currentCodeRepoAtom);
  const [search, setSearch] = useState("");
  const params = { projectId: project?.id ?? 0 };
  // Read again in place after a deletion: an invalidation would blank the
  // list until the answer is back (#Q6820).
  const { data, refetch } = useQuery(
    {
      enabled: Boolean(project && detail),
      key: ["code-branches", project?.id],
      handler: async () => api.listCodeBranches({ params }),
    },
    [project?.id],
  );
  const remove = useAction<[name: string], void>(
    {
      handler: async (_ctx, name) => {
        const ok = await dialog.confirm({
          title: tr("code.branches.delete.title", { args: [name] }),
          description: tr("code.branches.delete.description"),
          confirmLabel: tr("code.branches.delete.confirm"),
          destructive: true,
        });
        if (!ok) return;
        await api.deleteCodeBranch({ params, query: { name } });
        await refetch();
      },
    },
    [api, dialog, project?.id, refetch],
  );
  const clean = useAction<[names: string[]], void>(
    {
      handler: async (_ctx, names) => {
        const ok = await dialog.confirm({
          title:
            names.length === 1
              ? tr("code.branches.clean.title.one")
              : tr("code.branches.clean.title", {
                  args: [String(names.length)],
                }),
          description: names.join(", "),
          confirmLabel: tr("code.branches.delete.confirm"),
          destructive: true,
        });
        if (!ok) return;
        const { kept } = await api.deleteLandedCodeBranches({
          params,
          body: { names },
        });
        if (kept.length > 0) {
          toaster.error(
            tr("code.branches.clean.kept", {
              args: [kept.map((it) => it.name).join(", ")],
            }),
          );
        }
        await refetch();
      },
    },
    [api, dialog, project?.id, refetch],
  );
  const branches = data?.branches;
  // The tab counts the branches the repository was opened with: it follows
  // each list read since (#Q6834).
  useEffect(() => {
    const held = alepha.store.get(currentCodeRepoAtom);
    if (!branches || !held) return;
    if (held.repository.projectId !== project?.id) return;
    const listed = branches
      .map((it) => ({ name: it.name, sha: it.sha }))
      .sort((a, b) => (a.name < b.name ? -1 : 1));
    if (JSON.stringify(held.branches) === JSON.stringify(listed)) return;
    alepha.store.set(currentCodeRepoAtom, { ...held, branches: listed });
  }, [alepha, branches, project?.id]);
  const groups = useMemo(
    () => codeBranchGroups(branches ?? [], search),
    [branches, search],
  );
  if (!project || !detail) return null;
  const canDelete = canInProject(project, "code:write");
  const landed = (branches ?? [])
    .filter((it) => it.landed && !it.isDefault)
    .map((it) => it.name);

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="code-branches">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b px-3">
        <InputGroup className="h-7 w-64">
          <InputGroupAddon>
            <Search className="size-3.5" />
          </InputGroupAddon>
          <InputGroupInput
            aria-label={tr("code.branches.find")}
            placeholder={tr("code.branches.find")}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            className="text-[13px]"
          />
        </InputGroup>
        {canDelete && landed.length > 0 && (
          <Button
            size="sm"
            variant="minimal"
            className="text-muted-foreground ms-auto"
            loading={clean.loading}
            data-testid="code-branches-clean"
            onClick={() => void clean.run(landed)}
          >
            <Trash2 />
            {tr("code.branches.clean", { args: [String(landed.length)] })}
          </Button>
        )}
      </div>
      <div
        role="region"
        aria-label={tr("code.tab.branches")}
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scroll region must take focus for the keyboard to scroll it (WCAG 2.1.1)
        tabIndex={0}
        className="focus-visible:ring-ring/50 min-h-0 flex-1 overflow-y-auto pb-16 outline-none focus-visible:ring-[3px] focus-visible:ring-inset"
      >
        {branches && groups.length === 0 && (
          <LoreEmptyState
            mood="calm"
            title={
              search ? tr("code.branches.none") : tr("code.repo.empty.title")
            }
          />
        )}
        {groups.length > 0 && (
          <div
            aria-hidden
            className="text-muted-foreground flex h-8 items-end gap-3 px-5 pb-1 text-[11px] max-lg:hidden"
          >
            <span className="flex-1" />
            <span className="grid w-[200px] grid-cols-2">
              <span className="pe-3 text-end">
                {tr("code.branches.behind")}
              </span>
              <span className="ps-3">{tr("code.branches.ahead")}</span>
            </span>
            <span className="w-[84px]" />
            <span className="w-16" />
          </div>
        )}
        {groups.map((group) => {
          const { icon: Icon, hue } = GROUPS[group.key];
          return (
            <section
              key={group.key}
              className="mb-3"
              data-testid={`code-branches-${group.key}`}
            >
              <h2 className="flex h-8 items-center gap-2 px-5 text-[13px] font-medium max-sm:px-3">
                <Icon
                  aria-hidden
                  className="size-4"
                  style={{ color: `var(--fi-${hue})` }}
                />
                {tr(`code.branches.group.${group.key}`)}
                {group.branches.length > 1 && (
                  <span className="text-muted-foreground font-normal">
                    {group.branches.length}
                  </span>
                )}
              </h2>
              <ul>
                {group.branches.map((branch) => (
                  <CodeBranchRow
                    key={branch.name}
                    projectSlug={project.slug}
                    defaultBranch={detail.repository.defaultBranch}
                    branch={branch}
                    onDelete={
                      canDelete && !branch.isDefault
                        ? () => void remove.run(branch.name)
                        : undefined
                    }
                  />
                ))}
              </ul>
            </section>
          );
        })}
      </div>
    </div>
  );
};

export default CodeBranchesPage;

const GROUPS: Record<CodeBranchGroupKey, { icon: LucideIcon; hue: string }> = {
  default: { icon: Star, hue: "amber" },
  landing: { icon: PlaneLanding, hue: "green" },
  epics: { icon: Layers, hue: "indigo" },
  quests: { icon: Grid3x2, hue: "indigo" },
  runs: { icon: ListChecks, hue: "slate" },
  others: { icon: GitBranch, hue: "slate" },
};
