import { Button } from "@alepha/ui";
import { PlateLayout, type PlateTab } from "@alepha/ui/shell";
import {
  canInProject,
  capabilityOption,
  currentProjectAtom,
  formatReference,
} from "@lore/core/web";
import { useClient, useQuery, useQueryClient, useStore } from "alepha/react";
import { useForm, useFormValues } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { useRouter, useRouterState } from "alepha/react/router";
import { BookOpen, Download, Grid3x3, List, Plus } from "lucide-react";
import { useRef, useState } from "react";

import type { PersonaController } from "../../../../api/controllers/PersonaController.ts";
import type { RequirementController } from "../../../../api/controllers/RequirementController.ts";
import type { RequirementCoverageController } from "../../../../api/controllers/RequirementCoverageController.ts";
import type { UseCaseController } from "../../../../api/controllers/UseCaseController.ts";
import type { PersonaResource } from "../../../../api/schemas/personaResourceSchema.ts";
import type { RequirementCoverage } from "../../../../api/schemas/requirementCoverageSchema.ts";
import type { RequirementOverview } from "../../../../api/schemas/requirementOverviewSchema.ts";
import type { RequirementResource } from "../../../../api/schemas/requirementResourceSchema.ts";
import type { UseCaseResource } from "../../../../api/schemas/useCaseResourceSchema.ts";
import RequirementDetail from "../requirements/RequirementDetail.tsx";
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
 * the traceability matrix of the rows the table's filters keep, with the
 * selected requirement's impact chain and the coverage gaps in the pane
 * (#Q3774).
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
  const list = useQuery<RequirementResource[]>(
    {
      key: ["requirements", projectId],
      enabled: projectId > 0 && matrix,
      handler: async () =>
        await api.getRequirements({ params: { projectId }, query: {} }),
    },
    [api, projectId, matrix],
  );
  const useCaseApi = useClient<UseCaseController>();
  const personaApi = useClient<PersonaController>();
  const coverageApi = useClient<RequirementCoverageController>();
  const useCases = useQuery<UseCaseResource[]>(
    {
      key: ["use-cases", projectId],
      enabled: projectId > 0 && matrix,
      handler: async () =>
        await useCaseApi.getUseCases({ params: { projectId }, query: {} }),
    },
    [useCaseApi, projectId, matrix],
  );
  const personas = useQuery<PersonaResource[]>(
    {
      key: ["personas", projectId],
      enabled: projectId > 0 && matrix,
      handler: async () =>
        await personaApi.getPersonas({ params: { projectId }, query: {} }),
    },
    [personaApi, projectId, matrix],
  );
  const coverage = useQuery<RequirementCoverage>(
    {
      key: ["requirement-coverage", projectId, releaseId ?? 0],
      enabled: projectId > 0 && matrix,
      handler: async () =>
        await coverageApi.getRequirementCoverage({
          params: { projectId },
          query: releaseId ? { releaseId } : {},
        }),
    },
    [coverageApi, projectId, matrix, releaseId],
  );

  if (!project) return null;
  const all = list.data ?? [];
  const changed = overview.data?.sourceChanged ?? [];
  const current = selected > 0 ? one.data : undefined;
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
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 p-2">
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
                capabilityOption(project, "plan", "blockFailingMust") === true
              }
            />
          ) : null}
          {matrix ? (
            <div className="flex min-h-0 flex-1 flex-col">
              <div className="bg-background flex min-h-0 flex-1 flex-col overflow-hidden rounded-md border p-4">
                <TraceabilityMatrix
                  requirements={all.filter((row) => matches(row, values ?? {}))}
                  useCases={useCases.data ?? []}
                  personas={personas.data ?? []}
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
      </PlateLayout>
      {matrix ? (
        // Its cards never shrink (#Q4833): a Card clips its overflow, so in
        // this bounded column a long one was cut off instead of the pane
        // scrolling.
        <aside
          className="chrome flex w-96 shrink-0 flex-col gap-3 overflow-y-auto border-l p-3 *:shrink-0"
          data-testid="traceability-pane"
        >
          {current ? (
            <ImpactChain projectId={projectId} requirement={current} />
          ) : null}
          {coverage.data ? (
            <CoverageGaps
              projectId={projectId}
              canWrite={canWrite}
              coverage={coverage.data}
            />
          ) : null}
        </aside>
      ) : current ? (
        // Slides in from the end as it opens; switching to another
        // requirement keeps the pane mounted, so it does not replay.
        <aside className="animate-in fade-in-0 slide-in-from-end-8 w-96 shrink-0 overflow-y-auto border-l duration-200 motion-reduce:animate-none">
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
        </aside>
      ) : null}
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

/**
 * The table's filter, which replaces the static mode's field matching:
 * the search spans the reference, the statement and the chapter, and the
 * verification and the release are read from the row's nested fields.
 */
const matches = (
  row: RequirementResource,
  values: RequirementFilterValues,
): boolean => {
  const search = values.search?.trim().toLowerCase();
  if (
    search &&
    !`${formatReference("requirement", row.number)} ${row.statement} ${row.chapter ?? ""}`
      .toLowerCase()
      .includes(search)
  ) {
    return false;
  }
  if (values.status?.length && !values.status.includes(row.status)) {
    return false;
  }
  if (values.type?.length && !values.type.includes(row.type)) return false;
  if (values.priority?.length && !values.priority.includes(row.priority)) {
    return false;
  }
  if (values.verifiedBy) {
    const verified =
      values.verifiedBy === "usecases"
        ? row.criteria.length > 0
        : values.verifiedBy === "metric"
          ? !!row.metric
          : row.criteria.length === 0 && !row.metric;
    if (!verified) return false;
  }
  if (
    values.release &&
    String(row.targetRelease?.id ?? "") !== values.release
  ) {
    return false;
  }
  return true;
};
