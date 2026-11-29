import { Button, useToast } from "@alepha/ui";
import { Control } from "@alepha/ui/form";
import {
  currentProjectAtom,
  type I18n,
  useLoreEditorControl,
} from "@lore/core/web";
import { z } from "alepha";
import { useClient, useQuery, useStore } from "alepha/react";
import { useForm, useFormState, useFormValues } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import {
  AppWindow,
  Database,
  Frown,
  IdCard,
  KeyRound,
  ListTree,
  Plus,
  Save,
  Server,
  Shapes,
  ShieldUser,
  Target,
  UserRound,
  UserRoundSearch,
} from "lucide-react";
import { useEffect } from "react";

import type { PersonaController } from "../../../../api/controllers/PersonaController.ts";
import { personaInputSchema } from "../../../../api/schemas/personaInputSchema.ts";
import type { PersonaResource } from "../../../../api/schemas/personaResourceSchema.ts";
import PersonaAvatarField from "./PersonaAvatarField.tsx";

/**
 * The form's own shape: the persona's input, with its attributes edited as
 * `key=value` lines rather than as a record no control renders.
 */
const personaFormSchema = personaInputSchema
  .omit({ attributes: true })
  .extend({
    attributesText: z
      .text({ size: "long" })
      .max(20 * 330)
      .optional(),
  })
  .required({ name: true });

export interface PersonaFormProps {
  projectId: number;
  /**
   * Present: the form edits that persona; absent: it creates one.
   */
  persona?: PersonaResource;
  onSubmit: (persona: PersonaResource) => void;
}

/**
 * The persona form (#E153), in the right-hand drawer: one component for
 * create and edit, so the two never drift on validation.
 */
const PersonaForm = (props: PersonaFormProps) => {
  const { tr } = useI18n<I18n, "en">();
  const toaster = useToast();
  const [project] = useStore(currentProjectAtom);
  const personaApi = useClient<PersonaController>();
  const persona = props.persona;

  const form = useForm({
    id: "persona-form",
    schema: personaFormSchema,
    // Only on edit: `useForm` decodes its initial values, and an empty name
    // would fail `min(1)` before the drawer draws a field.
    initialValues: persona
      ? {
          kind: persona.kind,
          name: persona.name,
          role: persona.role ?? "",
          who: persona.who,
          goals: persona.goals,
          frustrations: persona.frustrations,
          alephaRole: persona.alephaRole ?? "",
          realm: persona.realm ?? "",
          attributesText: Object.entries(persona.attributes ?? {})
            .map(([key, value]) => `${key}=${value}`)
            .join("\n"),
          demoAccount: persona.demoAccount ?? "",
          demoSeed: persona.demoSeed ?? "",
          environmentApp: persona.environmentApp ?? "",
          environmentEnv: persona.environmentEnv ?? "",
        }
      : { kind: "human" as const },
    handler: async (data) => {
      const { attributesText, ...rest } = data;
      const attributes: Record<string, string> = {};
      for (const line of (attributesText ?? "").split("\n")) {
        const eq = line.indexOf("=");
        if (eq > 0)
          attributes[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
      }
      const body = {
        ...rest,
        name: data.name.trim(),
        attributes,
      };
      const saved = persona
        ? await personaApi.updatePersona({ params: { id: persona.id }, body })
        : await personaApi.createPersona({
            params: { projectId: props.projectId },
            body,
          });
      toaster.success(
        tr(
          persona
            ? "requirements.persona.toast.updated"
            : "requirements.persona.toast.created",
        ),
      );
      props.onSubmit(saved);
    },
  });

  const { loading } = useFormState(form, ["loading"]);
  const values = useFormValues(form);
  const app = String(values.environmentApp ?? "").trim();
  const env = String(values.environmentEnv ?? "").trim();
  // The roles the copy reported (#Q4598): a picker when it has, free text
  // with the reason when it has not.
  const choices = useQuery(
    {
      enabled: Boolean(app && env),
      key: ["persona-role-choices", props.projectId, app, env],
      handler: async () =>
        await personaApi.getPersonaRoleChoices({
          params: { projectId: props.projectId },
          query: { app, env },
        }),
    },
    [props.projectId, app, env],
  );
  const reported = choices.data?.reported ? choices.data.realms : undefined;
  const realm = String(values.realm ?? "");
  // Preset when the copy reports a single realm.
  const onlyRealm = reported?.length === 1 ? reported[0]?.realm : undefined;
  useEffect(() => {
    if (onlyRealm && !realm) form.input.realm.set(onlyRealm);
  }, [onlyRealm, realm, form]);
  const roleItems = (reported ?? [])
    .filter((it) => !realm || it.realm === realm)
    .flatMap((it) =>
      it.roles.map((role) => ({
        value: role.name,
        label:
          !realm && (reported ?? []).length > 1
            ? `${role.name} (${it.realm})`
            : role.name,
      })),
    );
  const current = String(values.alephaRole ?? "");
  // A value written before the copy reported stays pickable, so the form
  // never silently drops it: it is flagged on the persona instead.
  if (current && !roleItems.some((it) => it.value === current)) {
    roleItems.unshift({ value: current, label: current });
  }
  const canSave = persona
    ? personaApi.updatePersona.can()
    : personaApi.createPersona.can();

  // One editor for the three bodies: the same element, so the same
  // component identity, and `[[#Q12]]` and images work in each.
  const BodyEditor = useLoreEditorControl({
    kind: "persona",
    projectId: props.projectId,
    projectSlug: project?.slug ?? "",
    id: persona?.id,
  });

  return (
    <form {...form.props} className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-1 flex-col gap-4 overflow-y-auto p-4">
        {persona ? <PersonaAvatarField persona={persona} /> : null}
        <Control
          label={tr("requirements.persona.field.name")}
          description={tr("requirements.persona.field.name.helper")}
          input={form.input.name}
          icon={UserRound}
        />
        <Control
          label={tr("requirements.persona.field.kind")}
          input={form.input.kind}
          icon={Shapes}
        />
        <Control
          label={tr("requirements.persona.field.role")}
          description={tr("requirements.persona.field.role.helper")}
          input={form.input.role}
          icon={IdCard}
        />
        <Control
          label={tr("requirements.persona.field.who")}
          description={tr("requirements.persona.field.who.helper")}
          input={form.input.who}
          icon={UserRoundSearch}
          custom={BodyEditor}
        />
        <Control
          label={tr("requirements.persona.field.goals")}
          description={tr("requirements.persona.field.goals.helper")}
          input={form.input.goals}
          icon={Target}
          custom={BodyEditor}
        />
        <Control
          label={tr("requirements.persona.field.frustrations")}
          description={tr("requirements.persona.field.frustrations.helper")}
          input={form.input.frustrations}
          icon={Frown}
          custom={BodyEditor}
        />
        <div className="grid grid-cols-2 gap-4">
          <Control
            label={tr("requirements.persona.field.environmentApp")}
            input={form.input.environmentApp}
            icon={AppWindow}
          />
          <Control
            label={tr("requirements.persona.field.environmentEnv")}
            input={form.input.environmentEnv}
            icon={Server}
          />
        </div>
        {reported ? (
          <>
            <Control
              select
              label={tr("requirements.persona.field.realm")}
              description={tr("requirements.persona.field.realm.helper")}
              input={form.input.realm}
              icon={ListTree}
              items={reported.map((it) => ({
                value: it.realm,
                label: it.realm,
              }))}
            />
            <Control
              select
              label={tr("requirements.persona.field.alephaRole")}
              description={tr("requirements.persona.field.alephaRole.picked")}
              input={form.input.alephaRole}
              icon={KeyRound}
              items={roleItems}
            />
          </>
        ) : (
          <Control
            label={tr("requirements.persona.field.alephaRole")}
            description={tr(
              app && env
                ? "requirements.persona.field.alephaRole.unreported"
                : "requirements.persona.field.alephaRole.helper",
            )}
            input={form.input.alephaRole}
            icon={KeyRound}
          />
        )}
        <Control
          label={tr("requirements.persona.field.attributes")}
          description={tr("requirements.persona.field.attributes.helper")}
          input={form.input.attributesText}
          icon={ShieldUser}
          area
        />
        <Control
          label={tr("requirements.persona.field.demoAccount")}
          description={tr("requirements.persona.field.demoAccount.helper")}
          input={form.input.demoAccount}
          icon={UserRound}
        />
        <Control
          label={tr("requirements.persona.field.demoSeed")}
          description={tr("requirements.persona.field.demoSeed.helper")}
          input={form.input.demoSeed}
          icon={Database}
        />
      </div>
      <div className="bg-background flex shrink-0 justify-end gap-2 border-t p-4">
        <Button type="submit" disabled={!canSave} loading={loading}>
          {persona ? <Save className="size-4" /> : <Plus className="size-4" />}
          {tr(
            persona
              ? "requirements.persona.form.update"
              : "requirements.persona.form.create",
          )}
        </Button>
      </div>
    </form>
  );
};

export default PersonaForm;
