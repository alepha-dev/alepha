import { Button } from "@alepha/ui";
import { Control } from "@alepha/ui/form";
import type { ProjectEventController } from "@lore/core/api";
import {
  PROMPT_CHECKS,
  PROMPT_WEEKDAYS,
  type PromptCheck,
  type PromptResource,
} from "@lore/core/schemas";
import type { I18n } from "@lore/core/web";
import { z } from "alepha";
import { useAction, useClient, useQuery } from "alepha/react";
import { useForm, useFormValues } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { useRef } from "react";

import type { PromptController } from "../../../../api/controllers/PromptController.ts";
import PromptArgSelect from "./PromptArgSelect.tsx";
import {
  PROMPT_ON_SCHEDULES,
  PROMPT_ON_WHENS,
  type PromptOnFields,
  readPromptOn,
  writePromptOn,
} from "./promptOn.ts";

export interface PromptTriggerFormProps {
  projectId: number;
  prompt: PromptResource;
  /**
   * The row the server answered: the server checks a trigger before taking
   * it, so the form waits for its answer and keeps a refused value on its
   * field.
   */
  onSaved: (row: PromptResource) => void;
  /**
   * Draws a Cancel beside Save, locked while a save runs, e.g. in a dialog.
   */
  onCancel?: () => void;
  disabled?: boolean;
}

/**
 * A prompt's trigger (#Q4280, reworked by #Q4581): when it runs, picked
 * with controls (by hand, on events, on a schedule, or both) that write the
 * one `on` word the API, the CLI and MCP take, and a word written by hand
 * they cannot express kept as text, still editable. While the prompt runs
 * by hand only, nothing else shows; once triggered: what it checks first,
 * the value stored for each arg the trigger does not fill, its two ceilings,
 * and on events its settle window (#Q4501). One form, saved by its Save
 * button: the server checks the trigger as a whole, an event with an arg
 * left empty for instance, so a field-by-field save would be refused
 * half-way. A refusal (an unknown event, an arg left empty) is the
 * server's message, toasted, with the form left as it was.
 */
const PromptTriggerForm = (props: PromptTriggerFormProps) => {
  const { tr } = useI18n<I18n, "en">();
  const api = useClient<PromptController>();
  const eventsApi = useClient<ProjectEventController>();
  const { prompt } = props;
  const on = readPromptOn(prompt.on);

  const shape: Record<string, z.ZType> = {
    when: z.enum(PROMPT_ON_WHENS as [string, ...string[]]),
    events: z.array(z.text({ maxLength: 120 })).optional(),
    schedule: z.enum(PROMPT_ON_SCHEDULES as [string, ...string[]]),
    hour: z.text({ maxLength: 2 }),
    weekday: z.enum(PROMPT_WEEKDAYS as unknown as [string, ...string[]]),
    raw: z.string().max(1024).optional(),
    maxRunsPerHour: z.integer().min(1).max(60),
    maxRunsPerDay: z.integer().min(1).max(1000),
    settleSeconds: z.integer().min(0).max(3600),
  };
  const initial: Record<string, unknown> = {
    ...on,
    maxRunsPerHour: prompt.maxRunsPerHour,
    maxRunsPerDay: prompt.maxRunsPerDay,
    settleSeconds: prompt.settleSeconds,
  };
  shape.check = z
    .array(z.enum(PROMPT_CHECKS as unknown as [string, ...string[]]))
    .optional();
  initial.check = prompt.check ?? [];
  for (const arg of prompt.args) {
    shape[`arg_${arg.name}`] = z.string().max(120).optional();
    initial[`arg_${arg.name}`] = prompt.argValues?.[arg.name] ?? "";
  }

  // The args the prompt takes: Edit may add or rename one while the tab is
  // open, and the form's schema, its save and its options follow it.
  const argsKey = JSON.stringify(
    prompt.args.map((arg) => [arg.name, arg.type]),
  );
  const save = useAction<[values: Record<string, unknown>], void>(
    {
      handler: async (_ctx, values) => {
        const row = await api.updatePrompt({
          params: { projectId: props.projectId, name: prompt.name },
          body: {
            on: writePromptOn({
              when: values.when as PromptOnFields["when"],
              events: (values.events as string[] | undefined) ?? [],
              schedule: values.schedule as PromptOnFields["schedule"],
              hour: typeof values.hour === "string" ? values.hour : "0",
              weekday:
                typeof values.weekday === "string" ? values.weekday : "mon",
              raw: typeof values.raw === "string" ? values.raw : "",
            }),
            // In the order the server lists them, whatever the order picked.
            check: PROMPT_CHECKS.filter((check) =>
              ((values.check as string[] | undefined) ?? []).includes(check),
            ) as PromptCheck[],
            argValues: Object.fromEntries(
              prompt.args
                .map((arg) => {
                  const value = values[`arg_${arg.name}`];
                  return [arg.name, typeof value === "string" ? value : ""];
                })
                .filter(([, value]) => value),
            ),
            maxRunsPerHour: Number(values.maxRunsPerHour),
            maxRunsPerDay: Number(values.maxRunsPerDay),
            // Only when changed: an untouched field keeps following the
            // built-in's default rather than copying it onto the row.
            ...(Number(values.settleSeconds) !== prompt.settleSeconds
              ? { settleSeconds: Number(values.settleSeconds) }
              : {}),
          },
        });
        props.onSaved(row);
      },
    },
    [api, props.projectId, prompt.name, prompt.settleSeconds, argsKey],
  );
  // What the server holds of the trigger: a write it answered re-opens the
  // form on it, and a change elsewhere on the prompt (its pins) does not.
  const held = JSON.stringify([
    prompt.on,
    prompt.check,
    prompt.argValues,
    prompt.maxRunsPerHour,
    prompt.maxRunsPerDay,
    prompt.settleSeconds,
  ]);
  // The last choice the controls expressed, for the turn to "As written".
  const lastPicked = useRef<PromptOnFields["when"]>(
    on.when === "text" ? "manual" : on.when,
  );
  const form = useForm(
    {
      schema: z.object(shape) as never,
      initialValues: initial as never,
      handler: async (values: Record<string, unknown>) => {
        await save.run(values);
      },
      // Turning to "As written" opens on the word the controls hold, so
      // the events or the schedule just picked are not dropped.
      onChange: (key, value) => {
        if (key !== "when" || value !== "text") return;
        const current = form.currentValues as Record<string, unknown>;
        (form.input as Record<string, any>).raw.set(
          writePromptOn({
            when: lastPicked.current,
            events: (current.events as string[] | undefined) ?? [],
            schedule: current.schedule as PromptOnFields["schedule"],
            hour: typeof current.hour === "string" ? current.hour : "0",
            weekday:
              typeof current.weekday === "string" ? current.weekday : "mon",
            raw: "",
          }),
        );
      },
    },
    [prompt.name, held, argsKey],
  );
  const input = form.input as Record<string, never>;
  const values = useFormValues(form);
  const when = (values.when as PromptOnFields["when"] | undefined) ?? on.when;
  const schedule =
    (values.schedule as PromptOnFields["schedule"] | undefined) ?? on.schedule;
  if (when !== "text") lastPicked.current = when;
  const picked = (values.events as string[] | undefined) ?? [];
  const evented = when === "events" || when === "both";
  const scheduled = when === "schedule" || when === "both";
  const raw = typeof values.raw === "string" ? values.raw.trim() : "";
  // "As written" reading `manual` (or nothing) runs by hand only too.
  const triggered =
    when !== "manual" && !(when === "text" && (raw === "" || raw === "manual"));

  const catalog = useQuery(
    {
      enabled: evented,
      key: ["event-catalog", props.projectId],
      handler: ({ signal }) =>
        eventsApi.getProjectEventCatalog(
          { params: { projectId: props.projectId } },
          { request: { signal } },
        ),
      onError: () => {},
    },
    [eventsApi, props.projectId, evented],
  );
  const options = useQuery(
    {
      enabled: triggered && prompt.args.length > 0,
      key: ["prompt-arg-options", props.projectId, prompt.name],
      handler: async () =>
        Object.fromEntries(
          await Promise.all(
            prompt.args.map(async (arg) => [
              arg.name,
              (
                await api.listPromptArgOptions({
                  params: {
                    projectId: props.projectId,
                    name: prompt.name,
                    arg: arg.name,
                  },
                })
              ).items,
            ]),
          ),
        ) as Record<string, Array<{ value: string; label: string }>>,
    },
    [api, triggered, props.projectId, prompt.name, argsKey],
  );
  // The catalog's events the project can emit, and any the prompt already
  // listens to beside them, named by their key, so none is dropped unseen.
  // A personal event (a mention) starts no prompt (#Q4802).
  const known = (catalog.data?.items ?? []).filter(
    (it) => it.available && !it.personal,
  );
  const eventItems = [
    ...known.map((it) => ({ value: it.name, label: it.label || it.name })),
    ...[...on.events, ...picked]
      .filter((key, i, all) => all.indexOf(key) === i)
      .filter((key) => !known.some((it) => it.name === key))
      .map((key) => ({ value: key, label: key })),
  ];
  const busy = save.loading || !!props.disabled;
  const missingEvents = evented && picked.length === 0;
  const weekdays = [...PROMPT_WEEKDAYS.slice(1), PROMPT_WEEKDAYS[0]];

  return (
    <form
      {...form.props}
      className="flex flex-col gap-4"
      data-testid="prompt-trigger-form"
    >
      <Control
        select
        input={input.when}
        label={tr("prompts.trigger.on")}
        disabled={busy}
        triggerClassName="w-full sm:w-72"
        inputProps={{ "data-testid": "prompt-trigger-when" }}
        items={PROMPT_ON_WHENS.map((it) => ({
          value: it,
          label: tr(`prompts.trigger.when.${it}`),
        }))}
      />
      {when === "text" && (
        <Control
          input={input.raw}
          label={tr("prompts.trigger.raw")}
          description={tr("prompts.trigger.on.description")}
          disabled={busy}
          inputProps={{ "data-testid": "prompt-trigger-raw" }}
        />
      )}
      {evented && (
        <Control
          input={input.events}
          label={tr("prompts.trigger.events")}
          description={
            missingEvents
              ? tr("prompts.trigger.events.required")
              : tr("prompts.trigger.events.description")
          }
          disabled={busy || catalog.loading}
          items={eventItems}
          clearLabel={tr("prompts.trigger.events.none")}
          maxTriggerLength={60}
          countLabel={(count) =>
            tr("prompts.trigger.events.count", { args: [String(count)] })
          }
          inputProps={{ "data-testid": "prompt-trigger-events" }}
        />
      )}
      {scheduled && (
        <div className="flex flex-col gap-1">
          <div className="grid gap-3 sm:grid-cols-3">
            <Control
              select
              input={input.schedule}
              label={tr("prompts.trigger.schedule")}
              disabled={busy}
              inputProps={{ "data-testid": "prompt-trigger-schedule" }}
              items={PROMPT_ON_SCHEDULES.map((it) => ({
                value: it,
                label: tr(`prompts.trigger.schedule.${it}`),
              }))}
            />
            {schedule === "weekly" && (
              <Control
                select
                input={input.weekday}
                label={tr("prompts.trigger.weekday")}
                disabled={busy}
                inputProps={{ "data-testid": "prompt-trigger-weekday" }}
                items={weekdays.map((it) => ({
                  value: it,
                  label: tr(`prompts.weekday.${it}`),
                }))}
              />
            )}
            {(schedule === "daily" || schedule === "weekly") && (
              <Control
                select
                input={input.hour}
                label={tr("prompts.trigger.hour")}
                disabled={busy}
                inputProps={{ "data-testid": "prompt-trigger-hour" }}
                items={Array.from({ length: 24 }, (_, hour) => ({
                  value: String(hour),
                  label: tr("prompts.trigger.hour.value", {
                    args: [String(hour).padStart(2, "0")],
                  }),
                }))}
              />
            )}
          </div>
          <span className="text-muted-foreground text-xs">
            {tr("prompts.trigger.schedule.description")}
          </span>
        </div>
      )}
      {triggered && (
        <>
          <Control
            input={input.check}
            label={tr("prompts.trigger.check")}
            checkboxes
            disabled={busy}
            inputProps={{ "data-testid": "prompt-trigger-check" }}
            items={PROMPT_CHECKS.map((check) => ({
              value: check,
              label: tr(`prompts.check.${check}`),
            }))}
          />
          {prompt.args.map((arg) => (
            <PromptArgSelect
              key={arg.name}
              input={input[`arg_${arg.name}`]}
              label={tr("prompts.trigger.argValue", {
                args: [tr(`prompts.arg.${arg.type}`)],
              })}
              items={options.data?.[arg.name] ?? []}
              disabled={busy || options.loading}
            />
          ))}
          <div className="grid gap-3 sm:grid-cols-2">
            <Control
              input={input.maxRunsPerHour}
              label={tr("prompts.trigger.perHour")}
              number
              disabled={busy}
            />
            <Control
              input={input.maxRunsPerDay}
              label={tr("prompts.trigger.perDay")}
              number
              disabled={busy}
            />
          </div>
          {(evented || when === "text") && (
            <Control
              input={input.settleSeconds}
              label={tr("prompts.trigger.settle")}
              description={tr("prompts.trigger.settle.description")}
              number
              disabled={busy}
            />
          )}
        </>
      )}
      <div className="flex justify-end gap-2">
        {props.onCancel && (
          <Button
            type="button"
            variant="outlined"
            onClick={props.onCancel}
            disabled={save.loading}
          >
            {tr("prompts.cancel")}
          </Button>
        )}
        <Button
          type="submit"
          loading={save.loading}
          disabled={busy || missingEvents}
          data-testid="prompt-trigger-save"
        >
          {tr("prompts.save")}
        </Button>
      </div>
    </form>
  );
};

export default PromptTriggerForm;
