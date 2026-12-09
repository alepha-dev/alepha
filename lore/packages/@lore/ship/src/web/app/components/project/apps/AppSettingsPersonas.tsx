import { cn, textLinkUnderlineClassName, useDialog } from "@alepha/ui";
import { Control } from "@alepha/ui/form";
import { SettingsRow, SettingsSection } from "@alepha/ui/settings";
import {
  capabilityOption,
  currentProjectAtom,
  type I18n,
  useRank,
} from "@lore/core/web";
import { z } from "alepha";
import { useAction, useClient, useStore } from "alepha/react";
import { useForm } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";

import type { AppController } from "../../../../../api/controllers/AppController.ts";
import type { PersonaMode } from "../../../../../api/schemas/personaModeSchema.ts";
import { currentInstanceAtom } from "../../../atoms/currentInstanceAtom.ts";
import { currentInstancesAtom } from "../../../atoms/currentInstancesAtom.ts";

const personaModeFieldSchema = z.object({
  personaMode: z.enum(["off", "agents", "public"]),
});

/**
 * Who may sign in as this copy's personas (#Q4596): off, Lore's agents only,
 * or a public demo with a card per persona on the login page. Shown only
 * with Plan's Requirements on, where personas are declared, or while the
 * copy still has a mode other than off (#Q4868).
 *
 * Saves on change, like the host row. On an env named `production` a mode
 * other than off asks first, and the server refuses it without that answer.
 * A public demo on a copy that is not protected says so, with a link to
 * Protect the app: a warning, never a refusal.
 */
const AppSettingsPersonas = () => {
  const { tr } = useI18n<I18n, "en">();
  const { can } = useRank();
  const dialog = useDialog();
  const appApi = useClient<AppController>();
  const [project] = useStore(currentProjectAtom);
  const [instance, setInstance] = useStore(currentInstanceAtom);
  const [instances, setInstances] = useStore(currentInstancesAtom);

  const current: PersonaMode = instance?.personaMode ?? "off";

  const save = useAction<[mode: PersonaMode], boolean>(
    {
      handler: async (_ctx, mode) => {
        if (!project || !instance) return false;
        const production = instance.env === "production";
        if (mode !== "off" && production) {
          const ok = await dialog.confirm({
            title: tr("app.settings.personas.confirm.title"),
            description: [
              tr("app.settings.personas.confirm.description", {
                args: [`${instance.app}/${instance.env}`],
              }),
              // The page's warning, where the choice is made.
              ...(mode === "public" && !instance.siteGate
                ? [tr("app.settings.personas.unprotected")]
                : []),
            ].join(" "),
            confirmLabel: tr("app.settings.personas.confirm.action"),
            destructive: true,
          });
          if (!ok) {
            form.input.personaMode.set(current);
            return false;
          }
        }
        try {
          const updated = await appApi.updateApp({
            params: {
              projectId: project.id,
              app: instance.app,
              env: instance.env,
            },
            body: {
              personaMode: mode,
              ...(mode !== "off" && production
                ? { confirmProduction: true }
                : {}),
            },
          });
          setInstance(updated);
          setInstances(
            (instances ?? []).map((it) =>
              it.id === updated.id ? updated : it,
            ),
          );
          return true;
        } catch (error) {
          // Back to what the copy still has: nothing else re-seeds the field.
          form.input.personaMode.set(current);
          throw error;
        }
      },
    },
    [project, instance, instances, current],
  );

  const form = useForm({
    schema: personaModeFieldSchema,
    initialValues: { personaMode: current },
    handler: () => {},
    onChange: (_key, value) => {
      if (value !== current) void save.run(value as PersonaMode);
    },
  });

  if (!project || !instance || !capabilityOption(project, "ship", "deploy")) {
    return null;
  }
  // Personas are declared under Requirements (#E153): without it there is
  // nobody to sign in as (#Q4868). A copy that still carries a mode from the
  // days it was on keeps the section, the one control that turns it off.
  const requirements = capabilityOption(project, "plan", "requirements");
  if (!requirements && current === "off") {
    return null;
  }

  const publicUnprotected = current === "public" && !instance.siteGate;

  return (
    <SettingsSection
      id="personas"
      title={tr("app.settings.personas.title")}
      description={tr("app.settings.personas.description")}
    >
      <SettingsRow
        label={tr("app.settings.personas.label")}
        description={tr("app.settings.personas.redeploys")}
      >
        <Control
          select
          input={form.input.personaMode}
          label=""
          disabled={!can("app:manage") || save.loading}
          triggerClassName="w-full sm:w-72"
          inputProps={{
            "aria-label": tr("app.settings.personas.label"),
            "data-testid": "app-settings-persona-mode",
          }}
          // With Requirements off the section is kept to turn the mode off:
          // Off and the mode the copy has, nothing to turn on.
          items={(
            [
              { value: "off", label: tr("app.settings.personas.mode.off") },
              {
                value: "agents",
                label: tr("app.settings.personas.mode.agents"),
              },
              {
                value: "public",
                label: tr("app.settings.personas.mode.public"),
              },
            ] as const
          ).filter(
            (it) => requirements || it.value === "off" || it.value === current,
          )}
        />
      </SettingsRow>
      {requirements ? null : (
        <div className="px-4 pb-3">
          <div
            role="status"
            data-testid="app-settings-personas-requirements-off"
            className="border-warning/40 bg-warning/10 rounded-md border px-3 py-2 text-sm"
          >
            {tr("app.settings.personas.requirementsOff")}
          </div>
        </div>
      )}
      {publicUnprotected ? (
        <div className="px-4 pb-3">
          <div
            role="status"
            data-testid="app-settings-personas-unprotected"
            className="border-warning/40 bg-warning/10 rounded-md border px-3 py-2 text-sm"
          >
            {tr("app.settings.personas.unprotected")}{" "}
            <a
              href="#protect"
              className={cn(textLinkUnderlineClassName, "font-medium")}
            >
              {tr("app.settings.personas.protect")}
            </a>
          </div>
        </div>
      ) : null}
    </SettingsSection>
  );
};

export default AppSettingsPersonas;
