import { CardContent, Switch } from "@alepha/ui";
import { Control } from "@alepha/ui/form";
import { SettingsRow, SettingsSection } from "@alepha/ui/settings";
import type { PromptResource } from "@lore/core/schemas";
import type { I18n } from "@lore/core/web";
import { z } from "alepha";
import { useForm } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { useRef } from "react";

import PromptTriggerForm from "./run/PromptTriggerForm.tsx";
import { useAgentRunDefaults } from "./run/useAgentRunDefaults.ts";

export interface ProjectPromptSettingsProps {
  prompt: PromptResource;
  pages: Array<{ key: string; label: string }>;
  busy: boolean;
  /**
   * Saves the pins the multi select was set to, in the server's page order,
   * and says whether the server took them: refused ones put the select back
   * (#Q4580).
   */
  onPins: (pins: string[]) => Promise<boolean>;
  projectId: number;
  /**
   * The row the server answered for a trigger saved from the tab's form.
   */
  onTriggerSaved: (row: PromptResource) => void;
  onSwitch: (enabled: boolean) => void;
  /**
   * Saves the source the select was set to, and says whether the server
   * took it: a refused one puts the select back.
   */
  onSource: (source: PromptResource["source"]) => Promise<boolean>;
}

/**
 * A prompt's Settings tab (#Q4355), for `prompt:manage`: where it is pinned,
 * a multi select saved on change (#Q4580), and its source, a select saved on
 * change for a built-in and a custom prompt alike (#Q4409); then its
 * trigger in place, with its on/off switch and its form (#Q4581), where a
 * Trigger button opened a dialog. A custom prompt's words are edited from
 * the toolbar's Edit.
 *
 * It also says where its runs go (#Q4637): the Agent host and the agent
 * account it stores, or "Project default (<name>)", read from the
 * project's defaults, for a prompt that stores none.
 */
const ProjectPromptSettings = (props: ProjectPromptSettingsProps) => {
  const { tr } = useI18n<I18n, "en">();
  const { prompt } = props;
  const defaults = useAgentRunDefaults(props.projectId, true);
  // `known` is false while the defaults are read, or when the reader may
  // not read the accounts: no name then, rather than a wrong "none".
  const projectDefault = (name: string | undefined, known: boolean) =>
    name
      ? tr("prompts.settings.projectDefault", { args: [name] })
      : known
        ? tr("prompts.settings.projectDefaultNone")
        : tr("prompts.settings.projectDefaultUnread");
  const triggered = prompt.on !== "manual";
  // The last source the server took, ahead of the refetch that brings it
  // back on `prompt`: a second pick made before that refetch lands is
  // compared with it, not with the stale prop, so it is never dropped.
  const taken = useRef(prompt.source);
  const seen = useRef(prompt.source);
  if (seen.current !== prompt.source) {
    seen.current = prompt.source;
    taken.current = prompt.source;
  }
  const form = useForm(
    {
      schema: z.object({ source: z.enum(["none", "read", "write"]) }),
      initialValues: { source: prompt.source },
      // Picking a row is the write: there is nothing to submit beside it.
      keepDirty: false,
      handler: async () => {},
      onChange: (_key, value) => {
        const next = value as PromptResource["source"];
        if (next === taken.current) return;
        void props.onSource(next).then((saved) => {
          if (saved) taken.current = next;
          // A refused source puts the select back on the one in force.
          else form.input.source.set(taken.current);
        });
      },
    },
    [prompt.name, prompt.source],
  );
  // The pins, a multi select saved on change like the source (#Q4580):
  // where a Pin button opened a dialog holding this one field.
  const keys = new Set(props.pages.map((page) => page.key));
  const pinned = prompt.pins.filter((key) => keys.has(key));
  const pinsKey = pinned.join(",");
  const takenPins = useRef(pinsKey);
  const seenPins = useRef(pinsKey);
  if (seenPins.current !== pinsKey) {
    seenPins.current = pinsKey;
    takenPins.current = pinsKey;
  }
  const pinsForm = useForm(
    {
      schema: z.object({ pins: z.array(z.text({ maxLength: 32 })).optional() }),
      initialValues: { pins: pinned },
      keepDirty: false,
      handler: async () => {},
      onChange: (_key, value) => {
        const picked = (value as string[] | undefined) ?? [];
        // In the server's page order, whatever order they were picked in.
        const next = props.pages
          .filter((page) => picked.includes(page.key))
          .map((page) => page.key);
        const nextKey = next.join(",");
        if (nextKey === takenPins.current) return;
        void props.onPins(next).then((saved) => {
          if (saved) takenPins.current = nextKey;
          else
            pinsForm.input.pins.set(
              takenPins.current ? takenPins.current.split(",") : [],
            );
        });
      },
    },
    [prompt.name, pinsKey],
  );

  return (
    <div
      className="flex min-h-0 flex-1 flex-col gap-6 overflow-auto p-4"
      data-testid="prompt-page-settings"
    >
      <SettingsSection>
        <SettingsRow
          label={tr("prompts.table.pins")}
          description={tr("prompts.pins.description")}
        >
          <Control
            input={pinsForm.input.pins}
            label=""
            disabled={props.busy}
            triggerClassName="w-full sm:w-64"
            items={props.pages.map((page) => ({
              value: page.key,
              label: tr(`prompts.page.${page.key}`, { default: page.label }),
            }))}
            clearLabel={tr("prompts.pins.none")}
            maxTriggerLength={30}
            countLabel={(count) =>
              tr("prompts.pins.count", { args: [String(count)] })
            }
            inputProps={{
              "aria-label": tr("prompts.table.pins"),
              "data-testid": "prompt-settings-pins",
            }}
          />
        </SettingsRow>
        <SettingsRow
          label={tr("prompts.source")}
          description={tr("prompts.source.description")}
        >
          <Control
            select
            input={form.input.source}
            label=""
            disabled={props.busy}
            triggerClassName="w-full sm:w-48"
            inputProps={{
              "aria-label": tr("prompts.source"),
              "data-testid": "prompt-settings-source",
            }}
            items={[
              { value: "none", label: tr("prompts.source.none") },
              { value: "read", label: tr("prompts.source.read") },
              { value: "write", label: tr("prompts.source.write") },
            ]}
          />
        </SettingsRow>
        <SettingsRow label={tr("prompts.run.host")}>
          <span className="text-sm" data-testid="prompt-settings-host">
            {prompt.host ??
              projectDefault(defaults.defaultHost, !defaults.loading)}
          </span>
        </SettingsRow>
        <SettingsRow label={tr("prompts.run.account")}>
          <span className="text-sm" data-testid="prompt-settings-account">
            {prompt.agentAccount ??
              projectDefault(
                defaults.defaultAccount,
                defaults.accounts !== undefined,
              )}
          </span>
        </SettingsRow>
      </SettingsSection>
      <SettingsSection
        title={tr("prompts.table.trigger")}
        description={tr("prompts.trigger.description")}
      >
        {triggered && (
          <SettingsRow
            label={tr(
              prompt.enabled
                ? "prompts.trigger.enabled"
                : "prompts.trigger.disabled",
            )}
            description={tr("prompts.trigger.switch.description")}
          >
            <Switch
              checked={prompt.enabled}
              disabled={props.busy}
              onCheckedChange={(value) => props.onSwitch(value)}
              aria-label={tr(
                prompt.enabled
                  ? "prompts.trigger.disable"
                  : "prompts.trigger.enable",
              )}
              data-testid="prompt-page-switch"
            />
          </SettingsRow>
        )}
        <CardContent
          className="px-4 py-4"
          data-testid="prompt-settings-trigger"
        >
          <PromptTriggerForm
            projectId={props.projectId}
            prompt={prompt}
            disabled={props.busy}
            onSaved={props.onTriggerSaved}
          />
        </CardContent>
      </SettingsSection>
    </div>
  );
};

export default ProjectPromptSettings;
