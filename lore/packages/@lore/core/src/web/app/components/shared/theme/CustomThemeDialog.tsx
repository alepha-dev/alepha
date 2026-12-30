import {
  Alert,
  AlertDescription,
  Button,
  Dialog,
  DialogContent,
  DialogTitle,
  Segmented,
  useDialog,
} from "@alepha/ui";
import {
  Control,
  ControlNumber,
  FormFieldRequiredMarkerProvider,
  type SelectOption,
} from "@alepha/ui/form";
import { useAction, useInject, useStore } from "alepha/react";
import { useForm, useFormState, useFormValues } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { uiThemeListAtom, useColorMode, useTheme } from "alepha/react/ui";
import { CircleAlert } from "lucide-react";
import { type ReactNode, useState } from "react";

import {
  type CustomThemeForm,
  customThemeFormSchema,
} from "../../../../../schemas/customThemeFormSchema.ts";
import {
  type CustomThemeSettings,
  CustomThemes,
  type ThemeMode,
} from "../../../../../schemas/CustomThemes.ts";
import { THEME_RADII } from "../../../../../schemas/customThemeSchema.ts";
import type { ThemeBaseId } from "../../../../../schemas/ThemeBases.ts";
import {
  type ThemeFontRole,
  ThemeFonts,
} from "../../../../../schemas/ThemeFonts.ts";
import { MemberThemes } from "../../../services/MemberThemes.ts";
import CustomThemeContrast from "./CustomThemeContrast.tsx";
import CustomThemePreview from "./CustomThemePreview.tsx";
import ThemeColorControl from "./ThemeColorControl.tsx";
import { ThemeFontLoader } from "./ThemeFontLoader.ts";

export interface CustomThemeDialogProps {
  /**
   * The saved theme to change. Absent, a new one is made from the theme in
   * use.
   */
  themeId?: string;
  onClose: () => void;
}

/**
 * Makes or changes one of the member's own themes (#E269). Mounted to open.
 *
 * The page behind keeps its theme until the save: only the preview follows the
 * fields.
 */
const CustomThemeDialog = (props: CustomThemeDialogProps) => {
  const { tr } = useI18n();
  const dialog = useDialog();
  const themes = useInject(MemberThemes);
  const [list] = useStore(uiThemeListAtom);
  const { theme: current } = useTheme();
  const { resolved } = useColorMode();
  const [mode, setMode] = useState<ThemeMode>(resolved);
  // Said on opening: making room means closing the dialog, and losing the work.
  const [full, setFull] = useState(
    () =>
      !props.themeId &&
      list.filter((it) => it.base !== undefined).length >= MemberThemes.MAX,
  );

  // As it was on opening: a save or another tab changes the list and the theme
  // in use, and neither may change what is being edited.
  const [start] = useState(() => {
    const source = themes.get(props.themeId ?? current);
    return {
      id: props.themeId ?? themes.newId(),
      name:
        props.themeId && source
          ? source.name
          : CustomThemeDialog.freeName(
              tr("theme.dialog.defaultName"),
              list.map((it) => it.label),
            ),
      settings: source
        ? CustomThemes.settings(source)
        : CustomThemes.ofBase(themes.baseOf(current) ?? current),
    };
  });
  const [base, setBase] = useState<ThemeBaseId>(start.settings.base);

  const form = useForm({
    schema: customThemeFormSchema,
    initialValues: { name: start.name, ...start.settings },
    handler: async ({ name, ...settings }) => {
      setFull(false);
      const outcome = await themes.save(
        CustomThemes.toSaved({ id: start.id, name }, settings),
      );
      if (outcome === "nameTaken") {
        form.setErrors([
          { path: "/name", message: tr("theme.dialog.nameTaken") },
        ]);
      } else if (outcome === "limit") {
        setFull(true);
      } else {
        props.onClose();
      }
    },
    onChange: (key, value) => {
      if (key === "base" && value !== base) void changeBase(value);
    },
  });
  const { loading: saving } = useFormState(form);
  const values = useFormValues(form) as CustomThemeForm;
  // The base picked in the list is not the theme's until it is confirmed.
  const { name: _name, ...rest } = values;
  const settings: CustomThemeSettings = { ...rest, base };

  const fill = (next: CustomThemeSettings) => {
    setBase(next.base);
    form.setInitialValues({ name: form.currentValues.name, ...next });
  };

  const changeBase = async (next: ThemeBaseId) => {
    if (
      CustomThemes.isChanged(settings) &&
      !(await dialog.confirm({
        title: tr("theme.dialog.changeBase.title"),
        description: tr("theme.dialog.changeBase.description"),
        confirmLabel: tr("theme.dialog.changeBase.confirm"),
        cancelLabel: tr("theme.dialog.cancel"),
      }))
    ) {
      form.input.base.set(base);
      return;
    }
    fill(CustomThemes.ofBase(next));
  };

  const remove = useAction(
    {
      handler: async () => {
        const confirmed = await dialog.confirm({
          title: tr("theme.dialog.delete.title", { args: [start.name] }),
          description: tr("theme.dialog.delete.description"),
          confirmLabel: tr("theme.dialog.delete"),
          cancelLabel: tr("theme.dialog.cancel"),
          destructive: true,
        });
        if (!confirmed) return;
        await themes.delete(start.id);
        props.onClose();
      },
    },
    [start],
  );
  const busy = saving || remove.loading;

  const section = (title: string, children: ReactNode, action?: ReactNode) => (
    <section className="flex flex-col gap-3">
      <div className="flex min-h-7 items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );

  const fonts = (role: ThemeFontRole): SelectOption[] => [
    ...(role === "heading"
      ? [{ value: "text", label: tr("theme.dialog.fonts.same") }]
      : []),
    ...ThemeFonts.forRole(role).map((it) => ({
      value: it.id,
      label: it.label,
      fontFamily: it.stack,
    })),
  ];
  const loadFonts = (role: ThemeFontRole) => (open: boolean) => {
    if (open)
      ThemeFontLoader.load(ThemeFonts.forRole(role).map((it) => it.href));
  };

  const colors = form.input.colors.items[mode].items;

  return (
    <Dialog
      open
      // A click beside the dialog would lose every colour picked.
      disablePointerDismissal
      onOpenChange={(open) => {
        if (!open && !busy) props.onClose();
      }}
    >
      <DialogContent
        data-testid="custom-theme-dialog"
        className="flex h-[calc(100dvh-2rem)] max-h-[52rem] flex-col gap-0 overflow-hidden p-0 sm:max-w-4xl"
      >
        <DialogTitle className="border-b py-3 ps-4 pe-12">
          {props.themeId
            ? tr("theme.dialog.editTitle")
            : tr("theme.dialog.createTitle")}
        </DialogTitle>
        <form {...form.props} className="flex min-h-0 flex-1 flex-col">
          <div className="grid min-h-0 flex-1 grid-cols-1 content-start gap-6 overflow-y-auto p-4 min-[800px]:grid-cols-[minmax(0,1fr)_22rem]">
            <div className="flex flex-col gap-3 self-start min-[800px]:sticky min-[800px]:top-0 min-[800px]:order-2">
              <CustomThemePreview settings={settings} mode={mode} />
              <CustomThemeContrast colors={settings.colors[mode]} />
            </div>
            {/* Every field always holds a value: the marks would be noise. */}
            <FormFieldRequiredMarkerProvider value={false}>
              <div className="flex min-w-0 flex-col gap-6">
                <div className="grid gap-3 sm:grid-cols-2">
                  <Control
                    input={form.input.name}
                    label={tr("theme.dialog.name")}
                    icon={null}
                    autoComplete="off"
                  />
                  <Control
                    input={form.input.base}
                    label={tr("theme.dialog.base")}
                    icon={null}
                    items={list
                      .filter((it) => it.base === undefined)
                      .map((it) => ({ value: it.id, label: it.label }))}
                  />
                </div>
                {section(
                  tr("theme.dialog.colors"),
                  <div className="grid grid-cols-2 gap-3">
                    {CustomThemeDialog.COLORS.map((key) => (
                      <ThemeColorControl
                        key={`${mode}.${key}`}
                        input={colors[key]}
                        label={tr(`theme.dialog.colors.${key}`)}
                      />
                    ))}
                  </div>,
                  <Segmented
                    size="sm"
                    aria-label={tr("theme.dialog.mode")}
                    value={mode}
                    onChange={(next) => setMode(next as ThemeMode)}
                    options={[
                      {
                        value: "light",
                        label: tr("header.actions.colorMode.light"),
                      },
                      {
                        value: "dark",
                        label: tr("header.actions.colorMode.dark"),
                      },
                    ]}
                  />,
                )}
                {section(
                  tr("theme.dialog.fonts"),
                  <div className="grid gap-3 sm:grid-cols-3">
                    {(["text", "heading", "code"] as const).map((role) => (
                      <Control
                        key={role}
                        input={form.input.fonts.items[role]}
                        label={tr(`theme.dialog.fonts.${role}`)}
                        icon={null}
                        items={fonts(role)}
                        onPopupOpenChange={loadFonts(role)}
                      />
                    ))}
                  </div>,
                )}
                {section(
                  tr("theme.dialog.shape"),
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Control
                      input={form.input.radius}
                      label={tr("theme.dialog.radius")}
                      segmented
                      items={THEME_RADII.map(String)}
                    />
                    <ControlNumber
                      input={form.input.shadow}
                      label={tr("theme.dialog.shadow")}
                      slider
                      step={10}
                    />
                  </div>,
                )}
                {section(
                  tr("theme.dialog.effects"),
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                    {(["texture", "glow", "uppercaseHeadings"] as const).map(
                      (key) => (
                        <Control
                          key={key}
                          input={form.input[key]}
                          label={tr(`theme.dialog.effects.${key}`)}
                          switch
                        />
                      ),
                    )}
                  </div>,
                )}
              </div>
            </FormFieldRequiredMarkerProvider>
          </div>
          <div className="flex flex-col gap-2 border-t p-3">
            {full && (
              <Alert variant="destructive">
                <CircleAlert />
                <AlertDescription>
                  {tr("theme.dialog.limit", { args: [MemberThemes.MAX] })}
                </AlertDescription>
              </Alert>
            )}
            <div className="flex flex-wrap items-center gap-2">
              {props.themeId && (
                <Button
                  type="button"
                  variant="minimal"
                  intent="danger"
                  loading={remove.loading}
                  disabled={busy}
                  onClick={() => void remove.run()}
                >
                  {tr("theme.dialog.delete")}
                </Button>
              )}
              <Button
                type="button"
                variant="minimal"
                disabled={busy || !CustomThemes.isChanged(settings)}
                onClick={() => fill(CustomThemes.ofBase(base))}
              >
                {tr("theme.dialog.reset")}
              </Button>
              {/* Together, on a line of their own on a phone. */}
              <div className="ms-auto flex gap-2">
                <Button
                  type="button"
                  variant="outlined"
                  disabled={busy}
                  onClick={props.onClose}
                >
                  {tr("theme.dialog.cancel")}
                </Button>
                <Button type="submit" loading={saving} disabled={busy}>
                  {tr("theme.dialog.save")}
                </Button>
              </div>
            </div>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
};

/**
 * The colour fields, in reading order.
 */
CustomThemeDialog.COLORS = [
  "primary",
  "background",
  "card",
  "sidebar",
  "text",
  "mutedText",
  "border",
  "danger",
] as const;

/**
 * `name`, numbered from 2 when a theme already has it.
 */
CustomThemeDialog.freeName = (name: string, taken: string[]): string => {
  let free = name;
  for (let i = 2; taken.includes(free); i++) free = `${name} ${i}`;
  return free;
};

export default CustomThemeDialog;
