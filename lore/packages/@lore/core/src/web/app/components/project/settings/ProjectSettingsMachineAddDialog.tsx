import { Badge, ChoiceDialog, cn, Skeleton, useToast } from "@alepha/ui";
import { Control, type SelectOption } from "@alepha/ui/form";
import { useAction, useClient, useQuery, useQueryClient } from "alepha/react";
import { useForm, useFormValues } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { AlertCircle, Plus, Server, Share2 } from "lucide-react";
import { useMemo, useState } from "react";

import type { ProjectMachineController } from "../../../../../api/controllers/ProjectMachineController.ts";
import type { BorrowableMachine } from "../../../../../api/schemas/borrowableMachineSchema.ts";
import MachineModuleBadge from "../../machine/MachineModuleBadge.tsx";
import { MachineSummaryFormat } from "../../machine/machineSummaryFormat.ts";
import { machineAddBorrowFormSchema } from "./machineAddBorrowFormSchema.ts";
import { machineAddCreateFormSchema } from "./machineAddCreateFormSchema.ts";

export interface ProjectSettingsMachineAddDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: number;
  canCreate: boolean;
  canLend: boolean;
  /**
   * Called after a new machine is created so the page reveals its one-time
   * enrolment command and refreshes the list.
   */
  onCreated: (enrolmentToken: string) => Promise<void> | void;
  /**
   * Called after a machine is borrowed from another project so the page
   * refreshes the list.
   */
  onBorrowed: () => Promise<void> | void;
}

/**
 * Two-choice dialog for adding a machine to a project (#Q5656): either create
 * a fresh machine by slug (producing its one-time enrolment command) or borrow
 * an existing machine owned by another project where the caller holds
 * `machine:lend`.
 */
const ProjectSettingsMachineAddDialog = (
  props: ProjectSettingsMachineAddDialogProps,
) => {
  const { tr } = useI18n();
  const toaster = useToast();
  const api = useClient<ProjectMachineController>();
  const queryClient = useQueryClient();

  const defaultChoice: "create" | "borrow" = props.canCreate
    ? "create"
    : "borrow";
  const [selectedChoice, setSelectedChoice] = useState<
    "create" | "borrow" | undefined
  >(undefined);
  const choice = selectedChoice ?? defaultChoice;

  const createForm = useForm({
    schema: machineAddCreateFormSchema,
    initialValues: { slug: "" },
    handler: () => {},
  });
  const createValues = useFormValues(createForm);

  const borrowForm = useForm({
    schema: machineAddBorrowFormSchema,
    initialValues: { machineId: "" },
    handler: () => {},
  });
  const borrowValues = useFormValues(borrowForm);

  const borrowableQuery = useQuery(
    {
      enabled: props.open && props.canLend,
      key: ["project-machines-borrowable", props.projectId],
      handler: () =>
        api.listBorrowableMachines({
          params: { projectId: props.projectId },
        }),
    },
    [api, props.open, props.canLend, props.projectId],
  );

  const borrowable = borrowableQuery.data?.items ?? [];

  const handleOpenChange = (next: boolean) => {
    if (!next) {
      setSelectedChoice(undefined);
      createForm.reset();
      borrowForm.reset();
    }
    props.onOpenChange(next);
  };

  const slugValue = (createValues.slug ?? "").trim();
  const slugValid = MACHINE_SLUG_PATTERN.test(slugValue);
  const slugInvalid = slugValue.length > 0 && !slugValid;

  const selectedMachine = useMemo(
    () => borrowable.find((item) => item.id === borrowValues.machineId),
    [borrowable, borrowValues.machineId],
  );

  const machineOptions = useMemo<SelectOption[]>(
    () =>
      borrowable.map((machine) => {
        const capacity = MachineSummaryFormat.capacityCompact(machine.hardware);
        const platform = [machine.platform, machine.arch]
          .filter(Boolean)
          .join("/");
        const modules =
          machine.modules.length > 0 ? machine.modules.join(", ") : undefined;
        const version = machine.version ? `v${machine.version}` : undefined;
        const details = [
          machine.homeProjectTitle,
          capacity,
          platform || undefined,
          modules,
          version,
        ]
          .filter(Boolean)
          .join(" · ");

        return {
          value: machine.id,
          label: machine.label
            ? `${machine.slug} — ${machine.label}`
            : machine.slug,
          description: details,
          tag: machine.online
            ? tr("machines.state.online")
            : machine.enrolled
              ? tr("machines.state.offline")
              : tr("machines.state.waiting"),
          icon: (
            <span
              className={cn(
                "size-2 shrink-0 rounded-full",
                machine.online
                  ? "bg-success-text"
                  : machine.enrolled
                    ? "bg-danger-text"
                    : "bg-muted-foreground/50",
              )}
              aria-hidden="true"
            />
          ),
        };
      }),
    [borrowable, tr],
  );

  const submitAction = useAction<[active: "create" | "borrow"], void>(
    {
      handler: async (_ctx, active) => {
        if (active === "create") {
          if (!slugValid) return;
          const minted = await api.createMachine({
            params: { projectId: props.projectId },
            body: { slug: slugValue },
          });
          await props.onCreated(minted.enrolmentToken);
          handleOpenChange(false);
          return;
        }
        if (!selectedMachine) return;
        await api.lendMachine({
          params: {
            projectId: selectedMachine.homeProjectId,
            machine: selectedMachine.id,
          },
          body: { projectId: props.projectId },
        });
        queryClient.invalidate([
          "project-machines-borrowable",
          props.projectId,
        ]);
        toaster.success(
          tr("machines.toast.borrowed", { args: [selectedMachine.slug] }),
        );
        await props.onBorrowed();
        handleOpenChange(false);
      },
    },
    [
      api,
      props.projectId,
      props.onCreated,
      props.onBorrowed,
      props.onOpenChange,
      queryClient,
      selectedMachine,
      slugValid,
      slugValue,
      toaster,
      tr,
    ],
  );

  const renderSelectedPreview = (machine: BorrowableMachine) => {
    const capacity = MachineSummaryFormat.capacityCompact(machine.hardware);
    const platform = [machine.platform, machine.arch].filter(Boolean).join("/");
    return (
      <div
        data-testid="machine-borrow-preview"
        className="border-border bg-card flex flex-col gap-2 rounded-lg border p-3 text-xs"
      >
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="font-mono font-medium">{machine.slug}</span>
          {machine.label && (
            <span className="text-muted-foreground truncate">
              — {machine.label}
            </span>
          )}
          <span className="ms-auto flex items-center gap-1.5">
            <span
              className={cn(
                "size-1.5 rounded-full",
                machine.online
                  ? "bg-success-text"
                  : machine.enrolled
                    ? "bg-danger-text"
                    : "bg-muted-foreground/50",
              )}
              aria-hidden="true"
            />
            <span className="text-muted-foreground">
              {machine.online
                ? tr("machines.state.online")
                : machine.enrolled
                  ? tr("machines.state.offline")
                  : tr("machines.state.waiting")}
            </span>
          </span>
        </div>
        <div className="text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-1">
          <span>
            {tr("machines.add.borrow.homeProject", {
              args: [machine.homeProjectTitle],
            })}
          </span>
          {capacity && <span>· {capacity}</span>}
          {platform && <span>· {platform}</span>}
          {machine.version && (
            <span className="font-mono">· v{machine.version}</span>
          )}
        </div>
        {machine.modules.length > 0 && (
          <div className="flex flex-wrap items-center gap-1">
            {machine.modules.map((module) => (
              <MachineModuleBadge key={module} module={module} compact />
            ))}
          </div>
        )}
      </div>
    );
  };

  return (
    <ChoiceDialog<"create" | "borrow">
      open={props.open}
      onOpenChange={handleOpenChange}
      dialogTestId="machine-add-dialog"
      title={tr("machines.create.title")}
      description={tr("machines.add.description")}
      value={choice}
      onValueChange={setSelectedChoice}
      loading={submitAction.loading}
      cancelLabel={tr("common.cancel")}
      onConfirm={(active) => void submitAction.run(active)}
      choices={[
        {
          value: "create",
          testId: "machine-add-choice-create",
          title: tr("machines.add.create.title"),
          description: tr("machines.add.create.description"),
          icon: <Plus className="size-4" />,
          disabled: !props.canCreate,
          disabledReason: !props.canCreate
            ? tr("machines.add.create.noPermission")
            : undefined,
          confirmLabel: tr("machines.create.confirm"),
          confirmDisabled: !slugValid,
          content: (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                if (slugValid && !submitAction.loading) {
                  void submitAction.run("create");
                }
              }}
              className="flex flex-col gap-1.5"
            >
              <Control
                input={createForm.input.slug}
                label={tr("machines.create.label")}
                placeholder="ovh-2"
                disabled={submitAction.loading}
              />
              {slugInvalid && (
                <p
                  data-testid="machine-add-slug-error"
                  className="text-danger-text text-xs"
                >
                  {tr("machines.create.invalid")}
                </p>
              )}
            </form>
          ),
        },
        {
          value: "borrow",
          testId: "machine-add-choice-borrow",
          title: tr("machines.add.borrow.title"),
          description: tr("machines.add.borrow.description"),
          icon: <Share2 className="size-4" />,
          badge:
            props.canLend && borrowableQuery.data !== undefined ? (
              <Badge variant="secondary" className="h-4 px-1.5 text-[10px]">
                {borrowable.length}
              </Badge>
            ) : undefined,
          disabled: !props.canLend,
          disabledReason: !props.canLend
            ? tr("machines.add.borrow.noPermission")
            : undefined,
          confirmLabel: tr("machines.add.borrow.confirm"),
          confirmDisabled: !selectedMachine,
          content:
            borrowableQuery.loading && borrowableQuery.data === undefined ? (
              <div
                data-testid="machine-borrow-loading"
                className="flex flex-col gap-2"
              >
                <Skeleton className="h-4 w-20" />
                <Skeleton className="h-9 w-full rounded-md" />
              </div>
            ) : borrowableQuery.error ? (
              <div
                data-testid="machine-borrow-error"
                className="border-danger-text/30 bg-card text-danger-text flex items-center gap-2.5 rounded-lg border p-3.5 text-xs"
              >
                <AlertCircle className="size-4 shrink-0" aria-hidden />
                <span>{tr("machines.add.borrow.failed")}</span>
              </div>
            ) : borrowable.length === 0 ? (
              <div
                data-testid="machine-borrow-empty"
                className="border-border bg-card text-muted-foreground flex items-center gap-2.5 rounded-lg border border-dashed p-3.5 text-xs"
              >
                <Server className="size-4 shrink-0 opacity-60" aria-hidden />
                <span>{tr("machines.add.borrow.empty")}</span>
              </div>
            ) : (
              <div className="flex flex-col gap-3">
                <Control
                  input={borrowForm.input.machineId}
                  label={tr("machines.add.borrow.label")}
                  placeholder={tr("machines.add.borrow.placeholder")}
                  disabled={submitAction.loading}
                  select
                  items={machineOptions}
                />
                {selectedMachine && renderSelectedPreview(selectedMachine)}
              </div>
            ),
        },
      ]}
    />
  );
};

const MACHINE_SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/i;

export default ProjectSettingsMachineAddDialog;
