import {
  Badge,
  Button,
  Card,
  CardContent,
  Switch,
  useDialog,
  useToast,
} from "@alepha/ui";
import { Control } from "@alepha/ui/form";
import { settingsCardEdge } from "@alepha/ui/settings";
import type { I18n } from "@lore/core/web";
import { z } from "alepha";
import { useAction, useClient, useQuery, useQueryClient } from "alepha/react";
import { useForm } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { Send, Trash2 } from "lucide-react";

import type { ChatTelegramController } from "../../../../api/controllers/ChatTelegramController.ts";
import type { ChatAgentResource } from "../../../../api/schemas/chatAgentResourceSchema.ts";

export interface ChatTelegramSettingsCardProps {
  projectId: number;
  canManage: boolean;
  agents: ChatAgentResource[];
}

/**
 * Project Settings > Members > Agents > Telegram gateway card (#E202, #Q4902):
 * lets `chat:manage` configure a sealed Telegram bot token, choose the default
 * agent handle, toggle the bot on/off, or remove it. Never shows the saved
 * token back.
 */
const ChatTelegramSettingsCard = (props: ChatTelegramSettingsCardProps) => {
  const { tr } = useI18n<I18n, "en">();
  const toaster = useToast();
  const dialog = useDialog();
  const api = useClient<ChatTelegramController>();
  const queries = useQueryClient();
  const queryKey = ["chat-telegram-bot", props.projectId];

  const { data } = useQuery(
    {
      key: queryKey,
      enabled: props.projectId > 0,
      handler: () =>
        api.getChatTelegramBot({ params: { projectId: props.projectId } }),
      onError: () => {},
    },
    [api, props.projectId],
  );

  const refresh = () => queries.invalidate(queryKey);

  const save = useAction<
    [values: { botToken?: string; defaultAgent?: string; enabled: boolean }],
    void
  >(
    {
      handler: async (_ctx, values) => {
        await api.saveChatTelegramBot({
          params: { projectId: props.projectId },
          body: {
            ...(values.botToken?.trim()
              ? { botToken: values.botToken.trim() }
              : {}),
            defaultAgent: values.defaultAgent || null,
            enabled: values.enabled,
          },
        });
        refresh();
        toaster.success(tr("chat.telegram.saved"));
      },
    },
    [api, props.projectId],
  );

  const remove = useAction<[], void>(
    {
      handler: async () => {
        const confirmed = await dialog.confirm({
          title: tr("chat.telegram.removeTitle"),
          description: tr("chat.telegram.removeDescription"),
          confirmLabel: tr("chat.telegram.remove"),
          destructive: true,
        });
        if (!confirmed) return;
        await api.deleteChatTelegramBot({
          params: { projectId: props.projectId },
        });
        refresh();
        toaster.success(tr("chat.telegram.removed"));
      },
    },
    [api, props.projectId, dialog],
  );

  const configured = Boolean(data?.configured);
  const form = useForm(
    {
      schema: z.object({
        botToken: z.string().max(256).optional(),
        defaultAgent: z.string().max(40).optional(),
        enabled: z.boolean(),
      }),
      initialValues: {
        botToken: "",
        defaultAgent: data?.defaultAgent ?? "",
        enabled: configured ? Boolean(data?.enabled) : true,
      },
      handler: async (values) => {
        const res = await save.run(values);
        if (res.ok) {
          form.input.botToken.set("");
        }
      },
    },
    [props.projectId, configured, data?.defaultAgent, data?.enabled],
  );

  const agentItems = props.agents
    .filter((agent) => !agent.builtin)
    .map((agent) => ({
      value: agent.handle,
      label: `@${agent.handle} — ${agent.name}`,
    }));

  return (
    <Card className={settingsCardEdge} data-testid="chat-telegram-settings">
      <CardContent className="flex flex-col gap-4 px-4 py-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-1">
            <div className="flex items-center gap-2">
              <Send className="size-4 shrink-0" aria-hidden="true" />
              <span className="text-sm font-medium">
                {tr("chat.telegram.title")}
              </span>
              {configured && (
                <Badge variant={data?.enabled ? "default" : "secondary"}>
                  {data?.botUsername
                    ? `@${data.botUsername}`
                    : tr("chat.telegram.configured")}
                </Badge>
              )}
            </div>
            <span className="text-muted-foreground text-xs">
              {tr("chat.telegram.description")}
            </span>
          </div>
          {props.canManage && configured && (
            <Button
              size="sm"
              variant="outlined"
              loading={remove.loading}
              onClick={() => void remove.run()}
              data-testid="chat-telegram-remove"
            >
              <Trash2 className="size-3.5" aria-hidden="true" />
              {tr("chat.telegram.remove")}
            </Button>
          )}
        </div>

        {props.canManage ? (
          <form {...form.props} className="flex flex-col gap-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <Control
                password
                input={form.input.botToken}
                label={tr("chat.telegram.botToken")}
                description={tr(
                  configured
                    ? "chat.telegram.botToken.replace"
                    : "chat.telegram.botToken.description",
                )}
                placeholder={
                  configured ? "••••••••••••••••••••" : "123456:ABC-DEF..."
                }
                disabled={save.loading}
                inputProps={{
                  "data-testid": "chat-telegram-token",
                }}
              />
              <Control
                select
                clearable
                input={form.input.defaultAgent}
                label={tr("chat.telegram.defaultAgent")}
                description={tr("chat.telegram.defaultAgent.description")}
                clearLabel={tr("prompts.settings.chatAgent.default")}
                items={agentItems}
                disabled={save.loading}
                inputProps={{
                  "data-testid": "chat-telegram-default-agent",
                }}
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="flex items-center gap-2">
                <Switch
                  checked={Boolean(form.currentValues.enabled)}
                  disabled={save.loading}
                  onCheckedChange={(checked) => form.input.enabled.set(checked)}
                  aria-label={tr("chat.telegram.enabled")}
                  data-testid="chat-telegram-enabled"
                />
                <span className="text-xs">{tr("chat.telegram.enabled")}</span>
              </div>
              <Button
                type="submit"
                size="sm"
                loading={save.loading}
                data-testid="chat-telegram-save"
              >
                {tr("chat.telegram.save")}
              </Button>
            </div>
          </form>
        ) : (
          <p className="text-muted-foreground text-xs">
            {configured
              ? tr("chat.telegram.memberHint")
              : tr("chat.telegram.notConfigured")}
          </p>
        )}
      </CardContent>
    </Card>
  );
};

export default ChatTelegramSettingsCard;
