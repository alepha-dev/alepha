import { Button, Card, CardContent, Stepper, useToast } from "@alepha/ui";
import { useSettingsDialog } from "@alepha/ui/settings";
import { z } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import {
  useAlepha,
  useClient,
  useInject,
  useQuery,
  useStore,
} from "alepha/react";
import { useForm, useFormState } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { useRouter } from "alepha/react/router";
import {
  Activity,
  AppWindow,
  ArrowLeft,
  ArrowRight,
  BarChart3,
  BookOpen,
  GitBranch,
  Hammer,
  MessagesSquare,
  SquareCheckBig,
  SquareTerminal,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import type { ProjectController } from "../../../../api/controllers/ProjectController.ts";
import type { CapabilityKey } from "../../../../api/schemas/capabilityKeySchema.ts";
import { projectTitleSchema } from "../../../../api/schemas/projectTitleSchema.ts";
import { userProjectsAtom } from "../../atoms/userProjectsAtom.ts";
import { capabilityRegistry as registry } from "../../helpers/capabilityRegistry.ts";
import { storeHomeOverview } from "../../helpers/homeOverviewWrite.ts";
import PageHeader from "../shared/header/PageHeader.tsx";
import ProjectCreateBackdrop from "./ProjectCreateBackdrop.tsx";
import ProjectCreateBuildingScreen from "./ProjectCreateBuildingScreen.tsx";
import ProjectCreateStepCapabilities from "./ProjectCreateStepCapabilities.tsx";
import ProjectCreateStepName, {
  type ProjectCreateStepNameProps,
} from "./ProjectCreateStepName.tsx";
import ProjectCreateStepSetup from "./ProjectCreateStepSetup.tsx";

const MIN_BUILD_DURATION_MS = 1500;

/**
 * The icon for each capability's row in the pick step.
 *
 * Web-side because an icon is a React element and the registry has to stay
 * importable by the server. Keyed by the same enum, so a fifth capability is
 * one entry here and one declaration there.
 */
export const CAPABILITY_ICONS: Record<
  CapabilityKey,
  React.ComponentType<{ className?: string }>
> = {
  plan: SquareCheckBig,
  remember: BookOpen,
  build: GitBranch,
  ship: AppWindow,
  chat: MessagesSquare,
  prompts: SquareTerminal,
  activity: Activity,
  reports: BarChart3,
};

/**
 * What the wizard has collected: which capabilities, and the options inside
 * each.
 *
 * Options are kept for every capability, enabled or not, so unchecking one and
 * changing your mind does not silently reset what you had already set up.
 * Only the enabled ones are sent.
 */
interface CapabilityDraft {
  enabled: CapabilityKey[];
  options: Record<string, Record<string, boolean>>;
}

const ProjectCreate = () => {
  const client = useClient<ProjectController>();
  const [overview] = useStore(userProjectsAtom);
  const toaster = useToast();
  const router = useRouter();
  const account = useSettingsDialog("account");
  const alepha = useAlepha();
  const dateTime = useInject(DateTimeProvider);
  const { tr } = useI18n();
  const [step, setStep] = useState<number>(1);
  const [draft, setDraft] = useState<CapabilityDraft>(() => ({
    enabled: registry
      .all()
      .filter((it) => it.preselectedCapability)
      .map((it) => it.key),
    options: Object.fromEntries(
      registry
        .all()
        .map((it) => [it.key, registry.preselectedOptionsOf(it.key)]),
    ),
  }));
  // useForm builds its FormModel inside useMemo(..., []) — the handler is
  // created ONCE on first render and closes over `draft` from that render.
  // Toggling a capability re-renders this component but the form's stored
  // handler still sees the initial draft. Read via a ref that is always
  // current to dodge the stale closure (the alternative, `deps: [draft]`,
  // rebuilds the model on every toggle and wipes whatever title was typed).
  const draftRef = useRef(draft);
  draftRef.current = draft;

  /**
   * Which capabilities have something to ask on the setup step.
   *
   * ⚠️ **This is what makes `TOTAL_STEPS` stop being a constant.** A
   * Remember-only project has nothing to set up, so the
   * wizard is two steps instead of three - and a variable step count is
   * exactly the condition that fires the React 19 button hazard below.
   */
  const setupSections = draft.enabled.filter(
    (key) => registry.wizardOptionsOf(key).length > 0,
  );
  const hasSetup = setupSections.length > 0;
  const totalSteps = hasSetup ? 3 : 2;
  const forgingStep = totalSteps + 1;

  const initialValues = useMemo(() => {
    try {
      if (router.query.b) {
        return JSON.parse(decodeURIComponent(router.query.b));
      }
    } catch {
      // ignore
    }
  }, [router.query.b]);

  const form = useForm({
    initialValues,
    schema: z.object({
      // The server's own rule, so a title it refuses is refused here first.
      title: projectTitleSchema,
    }),
    onError: (error) => {
      toaster.error(error.message);
      // Back to the last step with controls on it: the "building" screen has
      // none, and a 409 (slug taken) or 403 (project cap) used to strand the
      // user on it. Read from the ref rather than `totalSteps`, which is
      // captured by the form model on first render.
      setStep(
        draftRef.current.enabled.some(
          (key) => registry.wizardOptionsOf(key).length > 0,
        )
          ? 3
          : 2,
      );
    },
    handler: async (body) => {
      // The forging screen. Computed rather than the literal 4, because the
      // wizard is two steps for a project with nothing to set up.
      setStep(
        draftRef.current.enabled.some(
          (key) => registry.wizardOptionsOf(key).length > 0,
        )
          ? 4
          : 3,
      );
      const startedAt = dateTime.nowMillis();
      const project = await client.createProject({
        body: {
          ...body,
          // Only the enabled ones. A row exists only for an enabled
          // capability, and the options of the others are kept in the draft
          // purely so unchecking one and changing your mind does not reset
          // what you had set up.
          capabilities: draftRef.current.enabled.map((key) => ({
            key,
            options: draftRef.current.options[key] ?? {},
          })),
        },
      });
      const elapsed = dateTime.nowMillis() - startedAt;
      if (elapsed < MIN_BUILD_DURATION_MS) {
        await new Promise((r) =>
          setTimeout(r, MIN_BUILD_DURATION_MS - elapsed),
        );
      }

      storeHomeOverview(alepha, await client.getHomeOverview());
      if (!project.pinned) {
        // Created all the same; the dock just had no slot left (#E139).
        toaster.info(tr("dock.full"), {
          action: {
            label: tr("dock.full.manage"),
            onClick: () => account.open("projects"),
          },
        });
      }

      await router.push("project", {
        params: { projectSlug: project.slug },
        meta: { firstOpen: true },
      });
    },
  });

  const formState = useFormState(form, ["values", "loading"]);
  const submitting = formState.loading;
  const titleValue = String(formState.values?.title ?? "").trim();
  const titleValid = projectTitleSchema.safeParse(titleValue).success;

  /*
   * Why the title is refused, said as it is typed. The form's own error only
   * exists after a submit, and Next is not one, so a title with a quote in it
   * used to sit there with Next greyed out and nothing saying why.
   *
   * One message per rule of `projectTitleSchema`, in its words rather than
   * zod's ("Invalid string: must match pattern ..."). Too short is the one
   * rule not reported: it is true of every name for its first two keystrokes,
   * and Next staying disabled says enough.
   */
  const titleError = (() => {
    if (!titleValue || titleValid) return undefined;
    if (titleValue.length > 24) return tr("project.create.name.tooLong");
    if (!/^[\p{L}\p{N}]/u.test(titleValue)) {
      return tr("project.create.name.firstChar");
    }
    const bad = titleValue.match(/[^\p{L}\p{N} _-]/u)?.[0];
    if (bad) {
      return tr("project.create.name.badChar", { args: [bad] });
    }
    return undefined;
  })();

  /*
   * Asked as the name is typed, so Next refuses a taken name on this step
   * rather than the create call refusing it three steps later. The server's
   * check is the same one `createProject` runs, so the two cannot disagree;
   * a race between here and submit still lands on the 409 in `onError`.
   *
   * Only a title the schema accepts is asked about: anything else is refused
   * by the form itself, and a cross beside an invalid title would claim the
   * name is taken when it is merely malformed.
   */
  const nameCheck = useQuery(
    {
      key: ["project-name-availability", titleValue],
      enabled: titleValid,
      debounce: 250,
      staleTime: [10, "seconds"],
      handler: async () => ({
        title: titleValue,
        ...(await client.checkProjectName({ query: { title: titleValue } })),
      }),
    },
    [titleValue],
  );
  const nameResult =
    titleValid && nameCheck.data?.title === titleValue
      ? nameCheck.data
      : undefined;
  const canAdvanceFromName = nameResult?.available === true;
  // "At least one" counts the pillars and Chat (#Q4007): Activity and Reports
  // are on by default and show what the others hold, so a project of those
  // two alone has nothing to show, and "none" is still not an answer.
  const hasSubject = draft.enabled.some(
    (key) => key !== "activity" && key !== "reports",
  );

  /*
   * One error for the field, whichever rule refused it: the title's own
   * shape first, then what the server said about the slug.
   */
  const nameError =
    titleError ??
    (nameResult?.reason === "taken"
      ? tr("project.create.name.taken")
      : nameResult?.reason === "reserved"
        ? tr("project.create.name.reserved")
        : undefined);
  const nameStatus: ProjectCreateStepNameProps["nameStatus"] = nameError
    ? "unavailable"
    : !titleValid
      ? undefined
      : nameResult
        ? "available"
        : "checking";

  /**
   * The step actually on screen.
   *
   * ⚠️ Clamped during render rather than corrected in an effect. Unchecking
   * the last capability with options while standing on step 3 leaves `step`
   * pointing at a step that no longer exists, and the obvious fix - a
   * `useEffect` calling `setStep` - is a cascading render that paints the
   * missing step for one frame first. Deriving it costs nothing and cannot
   * flash.
   */
  const activeStep = step === forgingStep ? step : Math.min(step, totalSteps);

  const titleInputId = form.input.title.props.id;
  useEffect(() => {
    if (activeStep !== 1 || !titleInputId) return;
    const el = document.getElementById(titleInputId) as HTMLInputElement | null;
    el?.focus();
  }, [activeStep, titleInputId]);

  const goNext = () => setStep(Math.min(totalSteps, activeStep + 1));
  const goBack = () => setStep(Math.max(1, activeStep - 1));

  const toggleCapability = (key: CapabilityKey) =>
    setDraft((current) => ({
      ...current,
      enabled: current.enabled.includes(key)
        ? current.enabled.filter((it) => it !== key)
        : [...current.enabled, key],
    }));

  const toggleOption = (key: CapabilityKey, option: string) =>
    setDraft((current) => ({
      ...current,
      options: {
        ...current.options,
        [key]: {
          ...current.options[key],
          [option]: !current.options[key]?.[option],
        },
      },
    }));

  /*
   * ⚠️ Refused HERE, not at submit (feedback #P2133). The reporter filled
   * three steps and was told "too many projects" by the response to the
   * create call - which is the worst possible moment, and was also WRONG,
   * because the server counted deleted projects while the page's own
   * `canCreate` did not. The count is one helper now, so this check and the
   * server's refusal cannot disagree.
   *
   * ⚠️ Fails OPEN on a missing overview. The Layout loader fills the atom for
   * every signed-in page, but a transient failure there must cost the guard
   * rather than the page: the server still refuses, at submit, which is
   * exactly where this started - a worse experience, not a broken one.
   */
  if (overview && !overview.canCreate) {
    return (
      <div className="bg-background relative isolate flex h-screen w-full flex-col items-center justify-center">
        <ProjectCreateBackdrop />
        <PageHeader />
        <div className="mx-auto flex w-full max-w-xl flex-col items-start gap-4 px-4">
          <h1 className="text-lg font-semibold">
            {tr("project.create.limit.title")}
          </h1>
          <p className="text-muted-foreground text-sm">
            {tr("project.create.limit.description", {
              args: [String(overview.maxProjects)],
            })}
          </p>
          <Button onClick={() => void router.push("home")}>
            {tr("project.create.limit.back")}
          </Button>
        </div>
      </div>
    );
  }

  if (activeStep === forgingStep) {
    return (
      <div className="bg-background relative isolate flex h-screen w-full flex-col items-center justify-center">
        <ProjectCreateBackdrop />
        <PageHeader showHome={false} />
        <ProjectCreateBuildingScreen message={tr("project.create.building")} />
      </div>
    );
  }

  const steps = [
    { key: "name", label: tr("project.create.stepper.name") },
    { key: "capabilities", label: tr("project.create.stepper.capabilities") },
    ...(hasSetup
      ? [{ key: "setup", label: tr("project.create.stepper.setup") }]
      : []),
  ];

  return (
    <div className="bg-background relative isolate flex h-full w-full flex-col overflow-y-auto">
      <ProjectCreateBackdrop />
      <PageHeader />
      <div className="mx-auto my-auto w-full max-w-xl px-4 py-16">
        <Stepper
          steps={steps}
          current={activeStep - 1}
          onStepClick={(index) => setStep(index + 1)}
        />
        <Card className="mt-4 shadow-sm">
          <CardContent className="flex flex-col gap-6 pt-2">
            {/* A form-level key handler that stops Enter submitting from a text
                field. The interactive elements are the inputs inside. */}
            {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions */}
            <form
              {...form.props}
              className="flex flex-col gap-6"
              onKeyDown={(e) => {
                if (
                  e.key === "Enter" &&
                  activeStep < totalSteps &&
                  !(e.target instanceof HTMLTextAreaElement)
                ) {
                  e.preventDefault();
                  if (activeStep === 1 && !canAdvanceFromName) return;
                  goNext();
                }
              }}
            >
              <div
                key={activeStep}
                className="animate-in fade-in slide-in-from-right-2 flex flex-col gap-5 duration-300"
              >
                {activeStep === 1 && (
                  <ProjectCreateStepName
                    title={tr("project.create.step.name")}
                    nameLabel={tr("project.create.name")}
                    nameHelper={tr("project.create.name.helper")}
                    nameError={nameError}
                    nameStatus={nameStatus}
                    input={form.input.title}
                  />
                )}
                {activeStep === 2 && (
                  <ProjectCreateStepCapabilities
                    title={tr("project.create.step.capabilities")}
                    helper={tr("project.create.step.capabilities.helper")}
                    capabilities={registry.all()}
                    generalLabel={tr("project.create.group.general")}
                    pillarsLabel={tr("project.create.group.pillars")}
                    enabled={draft.enabled}
                    onToggle={toggleCapability}
                    tr={tr}
                  />
                )}
                {activeStep === 3 && hasSetup && (
                  <ProjectCreateStepSetup
                    title={tr("project.create.step.setup")}
                    helper={tr("project.create.step.setup.helper")}
                    sections={setupSections.map((key) => ({
                      key,
                      capability: registry.get(key),
                      options: registry.wizardOptionsOf(key),
                    }))}
                    values={draft.options}
                    onToggle={toggleOption}
                    soonLabel={tr("project.create.soon")}
                    tr={tr}
                  />
                )}
              </div>

              <div className="flex items-center justify-between gap-3">
                {activeStep === 1 ? (
                  // The first step has no step behind it, so Back leaves the
                  // wizard for Home rather than sitting there disabled.
                  <Button
                    key="back-home"
                    href={router.path("home")}
                    variant="minimal"
                    size="sm"
                  >
                    <ArrowLeft className="size-4" />
                    {tr("project.create.back")}
                  </Button>
                ) : (
                  <Button
                    key="back-step"
                    type="button"
                    variant="minimal"
                    size="sm"
                    onClick={goBack}
                    disabled={submitting}
                  >
                    <ArrowLeft className="size-4" />
                    {tr("project.create.back")}
                  </Button>
                )}

                <div className="flex items-center gap-2">
                  {activeStep < totalSteps ? (
                    // `key` is critical: React 19 reconciles the ternary by
                    // reusing the same <button> DOM node and just flipping
                    // `type` between renders. When `goNext` advances step
                    // from N-1 to TOTAL_STEPS in the click handler, React's
                    // synchronous flush mutates `type` from "button" to
                    // "submit" mid-click — the browser then dispatches a
                    // real `submit` event on the form (skipping the final
                    // step). Distinct keys force unmount/remount, so the
                    // post-click default action sees the original button
                    // type. See: https://github.com/facebook/react/issues
                    <Button
                      key="next"
                      type="button"
                      size="lg"
                      onClick={goNext}
                      disabled={
                        (activeStep === 1 && !canAdvanceFromName) ||
                        (activeStep === 2 && !hasSubject)
                      }
                      className="h-11 px-6"
                    >
                      {tr("project.create.next")}
                      <ArrowRight className="size-4" />
                    </Button>
                  ) : (
                    <Button
                      key="submit"
                      type="submit"
                      size="lg"
                      disabled={!canAdvanceFromName || !hasSubject}
                      loading={submitting}
                      className="h-11 px-6"
                    >
                      <Hammer className="size-4" />
                      {tr("project.create.submit")}
                    </Button>
                  )}
                </div>
              </div>
            </form>
          </CardContent>
        </Card>
      </div>
    </div>
  );
};

export default ProjectCreate;
