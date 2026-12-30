import { Button, cn } from "@alepha/ui";
import { PlateLayout, type PlateTab } from "@alepha/ui/shell";
import {
  canInProject,
  capabilityOption,
  currentProjectAtom,
} from "@lore/core/web";
import { useClient, useQuery, useQueryClient, useStore } from "alepha/react";
import { useForm, useFormValues } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { useRouter, useRouterState } from "alepha/react/router";
import { BookOpen, Download, Grid3x3, List, Plus } from "lucide-react";
import { useRef, useState } from "react";

import type { RequirementController } from "../../../../api/controllers/RequirementController.ts";
import type { RequirementOverview } from "../../../../api/schemas/requirementOverviewSchema.ts";
import type { RequirementResource } from "../../../../api/schemas/requirementResourceSchema.ts";
import RequirementDetail from "../requirements/RequirementDetail.tsx";
import RequirementDetailSkeleton from "../requirements/RequirementDetailSkeleton.tsx";
import {
  type RequirementFilterValues,
  toRequirementFilter,
} from "../requirements/requirementFilterValues.ts";
import RequirementSheet from "../requirements/RequirementSheet.tsx";
import RequirementsSourceChanged from "../requirements/RequirementsSourceChanged.tsx";
import RequirementsTable, {
  requirementGroupingFormSchema,
} from "../requirements/RequirementsTable.tsx";
import RequirementsHover from "../shared/RequirementsHover.tsx";
import CoverageGaps from "../traceability/CoverageGaps.tsx";
import ImpactChain from "../traceability/ImpactChain.tsx";
import ReadinessBanner from "../traceability/ReadinessBanner.tsx";
import TraceabilityMatrix from "../traceability/TraceabilityMatrix.tsx";

/**
 * The Requirements page (#E153). It reads the groups and their counts, never
 * the requirements themselves (#E264): the List ({@link RequirementsTable})
 * reads a chapter's rows when it opens, and a row opens the detail pane
 * (`?requirement=15`), which reads its one requirement.
 *
 * Above it, a banner naming the requirements whose source changed, and a
 * release's readiness while a release is filtered. The Matrix view draws
 * the same groups against the epics and the personas, under the table's
 * filters, with the selected requirement's impact chain and the coverage gaps
 * in the pane (#Q3774).
 */
const RequirementsPage = () => {
  const { tr } = useI18n();
  const [project] = useStore(currentProjectAtom);
  const api = useClient<RequirementController>();
  const queries = useQueryClient();
  // This package's own page, named by string.
  const router = useRouter<any>();
  const routerState = useRouterState();
  const projectId = project?.id ?? 0;
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState(false);
  const [sourceChangedHidden, setSourceChangedHidden] = useState(false);
  const [view, setView] = useState<"list" | "matrix">("list");
  // The table's filter values, known once the table has restored them, and
  // settled: a keystroke in the search reads nothing.
  const [values, setValues] = useState<RequirementFilterValues>();
  const settling = useRef<ReturnType<typeof setTimeout>>(undefined);
  const settle = (next: RequirementFilterValues) => {
    clearTimeout(settling.current);
    if (values === undefined) setValues(next);
    else settling.current = setTimeout(() => setValues(next), 250);
  };
  const selected = Number(
    (routerState.query as Record<string, string> | undefined)?.requirement ?? 0,
  );

  const releases = useQuery<
    Array<{ id: number; tag?: string; title?: string; draftAt?: string }>
  >(
    {
      key: ["requirements-releases", projectId],
      enabled: projectId > 0,
      handler: async () =>
        await api.getRequirementReleases({ params: { projectId } }),
    },
    [api, projectId],
  );

  const grouping = useForm({
    id: "requirement-grouping",
    schema: requirementGroupingFormSchema,
    initialValues: { group: "chapter" as const },
    handler: async () => {},
  });
  const group = useFormValues(grouping).group ?? "chapter";

  const matrix = view === "matrix";
  const filter = toRequirementFilter(values ?? {}, matrix ? "chapter" : group);
  const { releaseId } = filter;
  const filterKey = JSON.stringify(filter);
  const overview = useQuery<RequirementOverview>(
    {
      key: ["requirements", projectId, "overview", filterKey],
      enabled: projectId > 0 && values !== undefined,
      keepPreviousData: true,
      handler: async () =>
        await api.getRequirementOverview({
          params: { projectId },
          body: filter,
        }),
    },
    [api, projectId, filterKey, values !== undefined],
  );
  const one = useQuery<RequirementResource>(
    {
      key: ["requirements", projectId, "one", selected],
      enabled: projectId > 0 && selected > 0,
      // The pane stays while the next requirement is read.
      keepPreviousData: true,
      handler: async () =>
        await api.getRequirementByNumber({
          params: { projectId, number: selected },
        }),
    },
    [api, projectId, selected],
  );

  if (!project) return null;
  const changed = overview.data?.sourceChanged ?? [];
  // The previous requirement stays while the next one is read, never in the
  // place of one that cannot be.
  const unreadable = one.error && one.data?.number !== selected;
  const current = selected > 0 && !unreadable ? one.data : undefined;
  // The URL already says a pane opens: it takes its width at once, so the
  // table does not move when the requirement arrives (#Q6537). A read that
  // failed is no longer loading, and leaves no pane.
  const reading = selected > 0 && !current && one.loading;
  const canWrite = canInProject(project, "requirement:write");
  const select = async (number?: number) =>
    await router.push("projectRequirements", {
      params: { projectSlug: project.slug },
      query: number ? { requirement: String(number) } : {},
    });
  // Every read of a requirement shares the prefix: the overview, the rows and
  // the pane.
  const refresh = () => {
    queries.invalidate(["requirements", projectId]);
  };

  // Whichever tab is open: exports and the import, small, at the end of
  // the plate's tab band.
  const pageActions = [
    {
      icon: BookOpen,
      label: tr("requirements.trace.export.testBook"),
      onClick: () =>
        void router.push("projectRequirementsTestBook", {
          params: { projectSlug: project.slug },
        }),
    },
    {
      icon: Download,
      label: tr("requirements.trace.export.csv"),
      onClick: () => {
        window.location.assign(
          `/api/projects/${projectId}/requirements/export${releaseId ? `?releaseId=${releaseId}` : ""}`,
        );
      },
    },
  ];
  // The page's create action, in the List's toolbar; the Matrix has none.
  const create = canWrite
    ? [
        {
          icon: Plus,
          label: tr("project.menu.create-requirement"),
          onClick: () => setCreating(true),
        },
      ]
    : [];

  // List and Matrix are the plate's two tabs, with no plate above them:
  // the breadcrumb names the page.
  const tabs: PlateTab[] = [
    {
      key: "list",
      label: tr("requirements.requirement.view.list"),
      icon: List,
    },
    {
      key: "matrix",
      label: tr("requirements.requirement.view.matrix"),
      icon: Grid3x3,
    },
  ];

  return (
    <RequirementsHover className="flex min-h-0 min-w-0 flex-1">
      <PlateLayout
        tabsVariant="pill"
        tabs={tabs}
        active={view}
        onSelect={(key) => setView(key as "list" | "matrix")}
        tabsTestId="requirements-views"
        tabsActions={
          <>
            {pageActions.map((it) => (
              <Button
                key={it.label}
                variant="minimal"
                size="sm"
                onClick={it.onClick}
              >
                <it.icon className="size-3.5" />
                {it.label}
              </Button>
            ))}
          </>
        }
        scroll={false}
        className="min-w-0 flex-1"
      >
        {/* The pane opens under the tab bar, which keeps the page's width. On a
            phone the matrix's pane is under the matrix, and an open
            requirement takes the list's place. */}
        <div
          className={cn(
            "flex min-h-0 min-w-0 flex-1",
            matrix && "max-md:flex-col max-md:overflow-y-auto",
          )}
        >
          <div
            className={cn(
              "flex min-h-0 min-w-0 flex-1 flex-col",
              matrix && "gap-2 p-2 max-md:h-96 max-md:flex-none",
              !matrix && (current || reading) && "max-md:hidden",
            )}
          >
            {/* The list fills the page, so the banners bring their own
                padding; the matrix is a box inside the page's. */}
            <div
              className={cn(
                "flex shrink-0 flex-col gap-2 empty:hidden",
                !matrix && "p-2",
              )}
            >
              {changed.length > 0 && !sourceChangedHidden ? (
                <RequirementsSourceChanged
                  requirements={changed}
                  onSelect={(number) => void select(number)}
                  // Hidden until the page is opened again: nothing is stored.
                  onDismiss={() => setSourceChangedHidden(true)}
                />
              ) : null}
              {releaseId && overview.data?.readiness ? (
                <ReadinessBanner
                  release={
                    releases.data?.find((it) => it.id === releaseId)?.tag ??
                    String(releaseId)
                  }
                  readiness={overview.data.readiness}
                  blocks={
                    capabilityOption(project, "plan", "blockFailingMust") ===
                    true
                  }
                />
              ) : null}
            </div>
            {matrix ? (
              <div className="flex min-h-0 flex-1 flex-col">
                <div className="bg-background flex min-h-0 flex-1 flex-col overflow-hidden rounded-md border p-4">
                  <TraceabilityMatrix
                    key={project.id}
                    projectId={projectId}
                    overview={overview.data}
                    filter={filter}
                    selected={selected || undefined}
                    onSelect={(number) => void select(number)}
                  />
                </div>
              </div>
            ) : (
              <RequirementsTable
                key={project.id}
                projectId={projectId}
                overview={overview}
                filter={filter}
                onFilterChange={settle}
                releases={releases.data ?? []}
                grouping={grouping}
                selected={selected || undefined}
                onSelect={(number) => void select(number)}
                actions={create}
              />
            )}
          </div>
          {matrix ? (
            // Its cards never shrink (#Q4833): a Card clips its overflow, so in
            // this bounded column a long one was cut off instead of the pane
            // scrolling.
            // No fill and no line of its own: its cards sit beside the matrix, on
            // the page's background, with the page's padding.
            <aside
              className="flex w-96 shrink-0 flex-col gap-2 overflow-y-auto p-2 ps-0 *:shrink-0 max-md:w-full max-md:overflow-visible max-md:ps-2 max-md:pt-0"
              data-testid="traceability-pane"
            >
              {current ? (
                <ImpactChain projectId={projectId} requirement={current} />
              ) : null}
              <CoverageGaps
                projectId={projectId}
                canWrite={canWrite}
                releaseId={releaseId}
              />
            </aside>
          ) : current || reading ? (
            // Slides in from the end as it opens; the read's answer and switching
            // to another requirement keep the pane mounted, so it does not replay.
            <aside className="animate-in fade-in-0 slide-in-from-end-8 w-96 shrink-0 overflow-y-auto border-l duration-200 motion-reduce:animate-none max-md:w-full max-md:border-l-0">
              {current ? (
                <RequirementDetail
                  key={current.id}
                  requirement={current}
                  releases={releases.data ?? []}
                  onChange={refresh}
                  onEdit={() => setEditing(true)}
                  onClose={() => void select(undefined)}
                  // Closed first: the pane must not read what is gone.
                  onDeleted={() => void select(undefined).then(refresh)}
                />
              ) : (
                <RequirementDetailSkeleton />
              )}
            </aside>
          ) : null}
        </div>
      </PlateLayout>
      <RequirementSheet
        projectId={projectId}
        open={creating}
        onOpenChange={setCreating}
        onSubmit={(saved) => {
          setCreating(false);
          refresh();
          void select(saved.number);
        }}
      />
      {current ? (
        <RequirementSheet
          key={`edit-${current.id}`}
          projectId={projectId}
          requirement={current}
          open={editing}
          onOpenChange={setEditing}
          onSubmit={() => {
            setEditing(false);
            refresh();
          }}
        />
      ) : null}
    </RequirementsHover>
  );
};

export default RequirementsPage;
