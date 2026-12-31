import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Segmented,
} from "@alepha/ui";
import { Control } from "@alepha/ui/form";
import {
  formatReference,
  PROMPT_ARG_FIELDS,
  PROMPT_ARG_TYPES,
  PROMPT_CONCURRENCIES,
  PROMPT_MAX_ARGS,
  type PromptArg,
  type PromptResource,
} from "@lore/core/schemas";
import { z } from "alepha";
import { useAction, useAlepha, useClient } from "alepha/react";
import { useForm, useFormValues } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { useEffect, useState } from "react";

import type { PromptController } from "../../../../api/controllers/PromptController.ts";

export interface PromptEditorDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: number;
  /**
   * `create` starts empty, `duplicate` from a prompt, `edit` a custom one.
   * A built-in's source is set on its page's Settings tab (#Q4409).
   */
  mode: "create" | "duplicate" | "edit";
  prompt?: PromptResource;
  /**
   * The row the server answered, which the page draws in place or inserts
   * (#Q4301): the server checks a prompt's name, args and content before
   * taking them, so the dialog waits for its answer and keeps a refused
   * value on its field.
   */
  onSaved: (row: PromptResource) => void;
}

const SLOTS = Array.from({ length: PROMPT_MAX_ARGS }, (_, index) => index);

/**
 * A custom prompt's editor (#Q4280): its name, title, description, args
 * (name, type and the statuses each accepts), its content with a legend of
 * the placeholders its args give, its source, and what a second run does
 * while one runs (#Q4354). A built-in is never edited here: its text and
 * args are Lore's.
 *
 * Three tabs inside one form and one Save (#Q4534): General (name, title,
 * description, source, a second run), Args (the four slots) and Content (the
 * text, with the legend of what the args give under it), so no tab scrolls at a laptop's height. Every panel
 * stays mounted, and a field refused in a hidden tab brings that tab
 * forward.
 */
const PromptEditorDialog = (props: PromptEditorDialogProps) => {
  const { tr } = useI18n();
  const api = useClient<PromptController>();
  const edit = props.mode === "edit";
  const shape: Record<string, z.ZType> = {
    name: z.string().max(64),
    title: z.string().max(120).optional(),
    description: z.string().max(2000).optional(),
    text: z.string().max(131_072).optional(),
    source: z.enum(["none", "read", "write"]),
    concurrency: z.enum(PROMPT_CONCURRENCIES),
    pipeline: z.string().max(64).optional(),
  };
  for (const slot of SLOTS) {
    shape[`arg${slot}_name`] = z.string().max(32).optional();
    shape[`arg${slot}_type`] = z.enum(PROMPT_ARG_TYPES).optional();
    shape[`arg${slot}_accepts`] = z.string().max(120).optional();
  }
  const initial: Record<string, unknown> = {
    name:
      props.mode === "duplicate"
        ? `${props.prompt?.name ?? "prompt"}-copy`.slice(0, 64)
        : (props.prompt?.name ?? ""),
    title: props.prompt?.title ?? "",
    description: props.prompt?.description ?? "",
    text: props.prompt?.text ?? "",
    source: props.prompt?.source ?? "read",
    concurrency: props.prompt?.concurrency ?? "queue",
    pipeline: props.prompt?.pipeline ?? "",
  };
  for (const slot of SLOTS) {
    const arg = props.prompt?.args[slot];
    if (arg) {
      initial[`arg${slot}_name`] = arg.name;
      initial[`arg${slot}_type`] = arg.type;
      initial[`arg${slot}_accepts`] = (arg.accepts ?? [])
        .map((it) => (arg.confirm?.includes(it) ? `${it}!` : it))
        .join(", ");
    }
  }

  const save = useAction<[values: Record<string, unknown>], void>(
    {
      handler: async (_ctx, values) => {
        const text = (key: string) => {
          const value = values[key];
          return typeof value === "string" && value.trim()
            ? value.trim()
            : undefined;
        };
        const args: PromptArg[] = [];
        for (const slot of SLOTS) {
          const name = text(`arg${slot}_name`);
          const type = values[`arg${slot}_type`] as PromptArg["type"];
          if (!name || !type) continue;
          const accepts = (text(`arg${slot}_accepts`) ?? "")
            .split(",")
            .map((it) => it.trim())
            .filter(Boolean);
          // An option of a choice ending in `!` needs a confirmation
          // (#Q6102), as the CLI writes it.
          const confirm =
            type === "choice"
              ? accepts
                  .filter((it) => it.endsWith("!"))
                  .map((it) => it.slice(0, -1))
              : [];
          const stored = props.prompt?.args.find(
            (it) => it.name === name && it.type === type,
          );
          args.push({
            name,
            type,
            ...(accepts.length
              ? {
                  accepts:
                    type === "choice"
                      ? accepts.map((it) => it.replace(/!$/, ""))
                      : accepts,
                }
              : {}),
            ...(confirm.length ? { confirm } : {}),
            // Not editable here, and never dropped by a save.
            ...(stored?.optional ? { optional: true } : {}),
          });
        }
        const body = {
          ...(text("title") ? { title: text("title") } : {}),
          description: text("description") ?? "",
          text: text("text") ?? "",
          args,
          source: values.source as PromptResource["source"],
          concurrency: values.concurrency as PromptResource["concurrency"],
          ...(edit || text("pipeline")
            ? { pipeline: text("pipeline") ?? null }
            : {}),
          // A copy keeps the original's rules folio (#Q6672); an edit leaves
          // the prompt's own as set.
          ...(props.mode === "duplicate" && props.prompt?.rules?.number
            ? { rules: formatReference("folio", props.prompt.rules.number) }
            : {}),
        };
        props.onSaved(
          edit && props.prompt
            ? await api.updatePrompt({
                params: { projectId: props.projectId, name: props.prompt.name },
                body,
              })
            : await api.createPrompt({
                params: { projectId: props.projectId },
                body: { ...body, name: text("name") ?? "" },
              }),
        );
        props.onOpenChange(false);
      },
    },
    [api, props.projectId, props.prompt?.name, props.mode],
  );

  const form = useForm(
    {
      schema: z.object(shape) as never,
      initialValues: initial as never,
      handler: async (values: Record<string, unknown>) => {
        await save.run(values);
      },
    },
    [props.open, props.prompt?.name, props.mode],
  );
  const values = useFormValues(form) as Record<string, unknown>;
  const alepha = useAlepha();
  const [tab, setTab] = useState<EditorTab>("general");
  // Every opening starts on General: compared during render, the way React
  // resets state on a prop change, rather than in an effect.
  const [wasOpen, setWasOpen] = useState(props.open);
  if (props.open !== wasOpen) {
    setWasOpen(props.open);
    if (props.open) setTab("general");
  }
  // A submit refused on a field in a hidden tab brings its tab forward:
  // the first one in the tabs' order, so the reader meets the errors as the
  // form reads. Only on a failed submit: fixing a field never moves the tab.
  useEffect(
    () =>
      alepha.events.on("form:submit:error", (event) => {
        if (event.id !== form.id) return;
        const tabs = Object.keys(form.errors).map(TAB_OF);
        if (tabs.length === 0 || tabs.includes(tab)) return;
        const first = (["general", "args", "content"] as const).find((it) =>
          tabs.includes(it),
        );
        if (first) setTab(first);
      }),
    [alepha, form, tab],
  );
  const input = form.input as Record<string, never>;
  const busy = save.loading;
  const legend = [
    "{{project}}",
    "{{slug}}",
    "{{projectUrl}}",
    ...SLOTS.flatMap((slot) => {
      const name = values[`arg${slot}_name`];
      const type = values[`arg${slot}_type`] as PromptArg["type"] | undefined;
      return typeof name === "string" && name && type
        ? PROMPT_ARG_FIELDS[type].map((field) => `{{${name}.${field}}}`)
        : [];
    }),
  ];

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="sm:max-w-2xl" data-testid="prompt-editor">
        <DialogHeader>
          <DialogTitle>
            {tr(`prompts.editor.${props.mode}`, {
              args: [props.prompt?.title ?? ""],
            })}
          </DialogTitle>
          <DialogDescription>
            {tr("prompts.editor.description")}
          </DialogDescription>
        </DialogHeader>
        <form {...form.props} className="flex flex-col gap-3">
          <Segmented
            data-testid="prompt-editor-tabs"
            className="self-start"
            options={[
              {
                value: "general",
                label: (
                  <span data-testid="prompt-tab-general">
                    {tr("prompts.editor.tab.general")}
                  </span>
                ),
              },
              {
                value: "args",
                label: (
                  <span data-testid="prompt-tab-args">
                    {tr("prompts.editor.tab.args")}
                  </span>
                ),
              },
              {
                value: "content",
                label: (
                  <span data-testid="prompt-tab-content">
                    {tr("prompts.editor.tab.content")}
                  </span>
                ),
              },
            ]}
            value={tab}
            onChange={(next) => setTab(next as EditorTab)}
          />
          {/* Every pane stays mounted, so the one Save sends the fields of all
              three: a hidden pane is only hidden. */}
          <div hidden={tab !== "general"} className="flex flex-col gap-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <Control
                input={input.name}
                label={tr("prompts.editor.name")}
                description={tr("prompts.editor.name.description")}
                disabled={busy || edit}
              />
              <Control
                input={input.title}
                label={tr("prompts.editor.title")}
                disabled={busy}
              />
            </div>
            <Control
              input={input.description}
              label={tr("prompts.editor.descriptionField")}
              disabled={busy}
            />
            <Control
              input={input.source}
              label={tr("prompts.source")}
              description={tr("prompts.source.description")}
              select
              items={[
                { value: "none", label: tr("prompts.source.none") },
                { value: "read", label: tr("prompts.source.read") },
                { value: "write", label: tr("prompts.source.write") },
              ]}
              disabled={busy}
            />
            <Control
              input={input.concurrency}
              label={tr("prompts.concurrency")}
              description={tr("prompts.concurrency.description")}
              select
              items={[
                {
                  value: "queue",
                  label: tr("prompts.concurrency.queue"),
                },
                {
                  value: "unique",
                  label: tr("prompts.concurrency.unique"),
                },
              ]}
              disabled={busy}
            />
            <Control
              input={input.pipeline}
              label={tr("prompts.editor.pipeline")}
              description={tr("prompts.editor.pipeline.description")}
              disabled={busy}
            />
          </div>
          <div hidden={tab !== "args"} className="flex flex-col gap-3">
            {SLOTS.map((slot) => (
              <div key={slot} className="grid gap-3 sm:grid-cols-3">
                <Control
                  input={input[`arg${slot}_name`]}
                  label={tr("prompts.editor.argName", {
                    args: [String(slot + 1)],
                  })}
                  // The first row shows what a value looks like (#Q4554).
                  placeholder={
                    slot === 0
                      ? tr("prompts.editor.argName.placeholder")
                      : undefined
                  }
                  disabled={busy}
                />
                <Control
                  input={input[`arg${slot}_type`]}
                  label={tr("prompts.editor.argType")}
                  select
                  items={PROMPT_ARG_TYPES.map((type) => ({
                    value: type,
                    label: tr(`prompts.arg.${type}`),
                  }))}
                  disabled={busy}
                />
                <Control
                  input={input[`arg${slot}_accepts`]}
                  label={tr("prompts.editor.argAccepts")}
                  placeholder={
                    slot === 0
                      ? tr("prompts.editor.argAccepts.placeholder")
                      : undefined
                  }
                  disabled={busy}
                />
              </div>
            ))}
          </div>
          <div hidden={tab !== "content"} className="flex flex-col gap-3">
            <Control
              input={input.text}
              label={tr("prompts.editor.text")}
              area
              disabled={busy}
            />
            <p
              className="text-muted-foreground text-xs"
              data-testid="prompt-legend"
            >
              {tr("prompts.editor.legend", { args: [legend.join(" ")] })}
            </p>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outlined"
              onClick={() => props.onOpenChange(false)}
              disabled={busy}
            >
              {tr("prompts.cancel")}
            </Button>
            <Button type="submit" loading={busy} data-testid="prompt-save">
              {tr("prompts.save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};

type EditorTab = "general" | "args" | "content";

/**
 * Which tab holds a field, by its JSON pointer (`/arg2_name`), so a refused
 * field in a hidden tab brings its tab forward (#Q4534).
 */
const TAB_OF = (pointer: string): EditorTab =>
  pointer.startsWith("/arg")
    ? "args"
    : pointer === "/text"
      ? "content"
      : "general";

export default PromptEditorDialog;
