import { Badge, Button, useDialog, useToast } from "@alepha/ui";
import { ConfigLayout } from "@alepha/ui/shell";
import { jobRepositoryOf } from "@lore/core/schemas";
import { canInProject, currentProjectAtom } from "@lore/core/web";
import { useAction, useClient, useQueryClient, useStore } from "alepha/react";
import { useActionForm, useFormState } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { RotateCcw, Trash2 } from "lucide-react";

import type { BotController } from "../../../../api/controllers/BotController.ts";
import {
  type BotResource,
  botBodySchema,
} from "../../../../api/schemas/botResourceSchema.ts";
import BotAvatar from "../BotAvatar.tsx";
import BotForm, { HOST_AGENT_PREFIX } from "./BotForm.tsx";

export interface BotPageFormProps {
  /**
   * The bot, as read: the form starts from it.
   */
  bot: BotResource;
  /**
   * Every tool name a bot may declare, from the list.
   */
  tools: string[];
  /**
   * Back to the list: Cancel, a phone's back link, and after a delete.
   */
  onBack: () => void;
  /**
   * Saved: the bot as the server now holds it. The form stays as it is.
   */
  onSaved: (bot: BotResource) => void;
  /**
   * Reset to its defaults: the bot as it now is, which the form starts
   * again from.
   */
  onReset: (bot: BotResource) => void;
}

/**
 * A bot's page once it is read (#Q5863): its `ConfigLayout`, the update
 * form its sections are bound to, and the reset or delete in its header.
 */
const BotPageForm = (props: BotPageFormProps) => {
  const { tr } = useI18n();
  const api = useClient<BotController>();
  const toaster = useToast();
  const dialog = useDialog();
  const queries = useQueryClient();
  const [project] = useStore(currentProjectAtom);
  const projectId = project?.id ?? 0;
  const canWrite = !!project && canInProject(project, "bot:manage");
  const { bot } = props;
  const hasRepo =
    jobRepositoryOf(project?.repositoryUrl, {
      provider: project?.repositoryProvider,
    }) !== undefined;
  const initialAccountValue = bot.agent
    ? `${HOST_AGENT_PREFIX}${bot.agent}`
    : (bot.agentAccountName ?? bot.agentAccountId ?? null);
  // A built-in is saved by its handle (#E240): its first edit stores the
  // project's override.
  const builtin = bot.builtin ? bot : undefined;
  // The list reads again; the bot's own read is the page's to update, so
  // a save never blanks the page it was made on.
  const refresh = () => queries.invalidate(["bots", projectId]);

  const form = useActionForm(api.updateBot, {
    id: "bot-edit",
    schema: botBodySchema.partial(),
    params: { projectId, botId: bot.id },
    initialValues: {
      name: bot.name,
      prePrompt: bot.prePrompt ?? "",
      ...(builtin ? {} : { sprite: bot.sprite }),
      host: bot.hostSlug ?? bot.hostId ?? null,
      agentAccount: initialAccountValue,
      model: bot.model ?? null,
      ...(builtin?.mode === "job"
        ? {}
        : { source: bot.source ?? (hasRepo ? "read" : "none") }),
      tools: bot.tools ?? [],
    },
    onSuccess: (saved) => {
      refresh();
      props.onSaved(saved as BotResource);
      toaster.success(tr("chat.bots.saved"));
    },
  });
  const { loading } = useFormState(form, ["loading"]);

  const remove = useAction(
    {
      handler: async () => {
        const confirmed = await dialog.confirm({
          title: tr("chat.bots.deleteTitle", { args: [bot.name] }),
          description: tr("chat.bots.deleteDescription"),
          confirmLabel: tr("chat.bots.deleteConfirm"),
          destructive: true,
        });
        if (!confirmed) return;
        await api.deleteBot({ params: { projectId, botId: bot.id } });
        queries.invalidate(["bots", projectId]);
        toaster.success(tr("chat.bots.deleted"));
        props.onBack();
      },
    },
    [api, projectId, bot.id, dialog],
  );

  // Back to a built-in's defaults (#E240): its override is deleted.
  const reset = useAction(
    {
      handler: async () => {
        const confirmed = await dialog.confirm({
          title: tr("chat.bots.resetTitle", { args: [bot.name] }),
          description: tr("chat.bots.resetDescription"),
          confirmLabel: tr("chat.bots.resetConfirm"),
        });
        if (!confirmed) return;
        const defaults = await api.resetBot({
          params: { projectId, botId: bot.handle },
        });
        refresh();
        toaster.success(tr("chat.bots.resetDone"));
        props.onReset(defaults);
      },
    },
    [api, projectId, bot.handle, dialog],
  );

  const busy = loading || remove.loading || reset.loading;
  const actions = !canWrite ? undefined : bot.builtin ? (
    bot.overridden ? (
      <Button
        type="button"
        variant="outlined"
        size="sm"
        disabled={busy}
        loading={reset.loading}
        data-testid="bot-reset"
        onClick={() => void reset.run()}
      >
        <RotateCcw />
        {tr("chat.bots.reset")}
      </Button>
    ) : undefined
  ) : (
    <Button
      type="button"
      variant="outlined"
      size="sm"
      disabled={busy}
      loading={remove.loading}
      data-testid="bot-delete"
      className="text-danger-text"
      onClick={() => void remove.run()}
    >
      <Trash2 />
      {tr("chat.bots.delete")}
    </Button>
  );

  return (
    <form
      data-testid="bot-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (canWrite) void form.submit();
      }}
    >
      <ConfigLayout
        data-testid="bot-page"
        // The breadcrumb's "Bots" is the way back to the list (#Q5900). The
        // top bar drops the breadcrumb below `sm`, so a phone, and only a
        // phone, keeps the link above the name.
        className="sm:[&_[data-slot=config-layout-back]]:hidden"
        back={{
          label: tr("chat.bots.page.back"),
          href: `/${project?.slug ?? ""}/settings/bots`,
          onClick: props.onBack,
        }}
        identity={
          <BotAvatar
            name={bot.name}
            sprite={bot.sprite}
            builtin={bot.builtin ? bot.handle : undefined}
            className="size-12 rounded-xl"
          />
        }
        title={bot.name}
        subtitle={`@${bot.handle}`}
        badges={
          <>
            {bot.builtin && (
              <Badge variant="tint" tone="violet">
                {tr("chat.bots.builtin")}
              </Badge>
            )}
            {bot.builtin && bot.overridden && (
              <Badge variant="outline" data-testid="bot-page-overridden">
                {tr("chat.bots.overridden")}
              </Badge>
            )}
          </>
        }
        actions={actions}
        footer={
          canWrite ? (
            <>
              <Button type="button" variant="outlined" onClick={props.onBack}>
                {tr("chat.bots.form.cancel")}
              </Button>
              <Button
                type="submit"
                loading={loading}
                disabled={busy}
                data-testid="bot-save"
              >
                {tr("chat.bots.form.save")}
              </Button>
            </>
          ) : undefined
        }
      >
        <BotForm
          projectId={projectId}
          hasRepo={hasRepo}
          form={form}
          input={form.input}
          {...(builtin ? { builtin } : {})}
          tools={props.tools}
          readOnly={!canWrite}
        />
      </ConfigLayout>
    </form>
  );
};

export default BotPageForm;
