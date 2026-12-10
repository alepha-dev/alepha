import { Badge, Button, Card, CardContent, Switch, useToast } from "@alepha/ui";
import { AccountPage } from "@alepha/ui/account";
import { SettingsHeading, settingsCardEdge } from "@alepha/ui/settings";
import type { I18n } from "@lore/core/web";
import { useAction, useClient, useQuery, useQueryClient } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Copy, Link2, Send, Unlink } from "lucide-react";

import type { ChatTelegramController } from "../../../../api/controllers/ChatTelegramController.ts";

/**
 * Account dialog > Telegram (#E202, #Q4902): lets a member link or unlink
 * their Telegram account per project via a short-lived `/start <code>` token
 * and toggle prompt-reply forwarding.
 */
const AccountTelegram = () => {
  const { tr } = useI18n<I18n, "en">();
  const toaster = useToast();
  const api = useClient<ChatTelegramController>();
  const queries = useQueryClient();
  const queryKey = ["my-telegram-links"];

  const { data, loading } = useQuery(
    {
      key: queryKey,
      handler: () => api.listMyTelegramLinks(),
    },
    [api],
  );
  const items = data?.items ?? [];
  const refresh = () => queries.invalidate(queryKey);

  const generateCode = useAction<[projectId: number], void>(
    {
      handler: async (_ctx, projectId) => {
        await api.createMyTelegramLinkCode({ params: { projectId } });
        refresh();
      },
    },
    [api],
  );

  const unlink = useAction<[projectId: number], void>(
    {
      handler: async (_ctx, projectId) => {
        await api.deleteMyTelegramLink({ params: { projectId } });
        refresh();
        toaster.success(tr("account.telegram.unlinked"));
      },
    },
    [api],
  );

  const toggleForward = useAction<
    [projectId: number, forwardPromptReplies: boolean],
    void
  >(
    {
      handler: async (_ctx, projectId, forwardPromptReplies) => {
        await api.updateMyTelegramLink({
          params: { projectId },
          body: { forwardPromptReplies },
        });
        refresh();
      },
    },
    [api],
  );

  const copyCommand = async (code: string) => {
    try {
      await navigator.clipboard.writeText(`/start ${code}`);
      toaster.success(tr("account.telegram.copied"));
    } catch {
      // Clipboard unavailable in headless environments.
    }
  };

  return (
    <AccountPage variant="form">
      <div className="flex flex-col gap-4" data-testid="account-telegram">
        <SettingsHeading
          title={tr("account.telegram.title")}
          description={tr("account.telegram.description")}
        />

        {!loading && items.length === 0 && (
          <Card className={settingsCardEdge}>
            <CardContent className="flex items-center gap-3 px-4 py-6">
              <Send
                className="text-muted-foreground size-4 shrink-0"
                aria-hidden="true"
              />
              <p className="text-muted-foreground text-xs">
                {tr("account.telegram.empty")}
              </p>
            </CardContent>
          </Card>
        )}

        {items.map((item) => (
          <Card
            key={item.projectId}
            className={settingsCardEdge}
            data-testid={`account-telegram-project-${item.projectId}`}
          >
            <CardContent className="flex flex-col gap-3 px-4 py-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-col gap-0.5">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium">
                      {item.projectTitle}
                    </span>
                    {item.botUsername && (
                      <span className="text-muted-foreground font-mono text-xs">
                        @{item.botUsername}
                      </span>
                    )}
                    <Badge variant={item.linked ? "default" : "secondary"}>
                      {tr(
                        item.linked
                          ? "account.telegram.status.linked"
                          : "account.telegram.status.unlinked",
                      )}
                    </Badge>
                  </div>
                  {item.linked && item.telegramUsername && (
                    <span className="text-muted-foreground text-xs">
                      {tr("account.telegram.linkedAs", {
                        args: [`@${item.telegramUsername}`],
                      })}
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  {!item.linked && item.canChat && (
                    <Button
                      size="sm"
                      variant="outlined"
                      loading={generateCode.loading}
                      onClick={() => void generateCode.run(item.projectId)}
                      data-testid={`telegram-generate-code-${item.projectId}`}
                    >
                      <Link2 className="size-3.5" aria-hidden="true" />
                      {tr("account.telegram.generateCode")}
                    </Button>
                  )}
                  {item.linked && (
                    <Button
                      size="sm"
                      variant="outlined"
                      loading={unlink.loading}
                      onClick={() => void unlink.run(item.projectId)}
                      data-testid={`telegram-unlink-${item.projectId}`}
                    >
                      <Unlink className="size-3.5" aria-hidden="true" />
                      {tr("account.telegram.unlink")}
                    </Button>
                  )}
                </div>
              </div>

              {!item.canChat && (
                <p className="text-muted-foreground text-xs">
                  {tr("account.telegram.noPermission")}
                </p>
              )}

              {item.linkCode && !item.linked && (
                <div
                  className="bg-muted/50 flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2"
                  data-testid={`telegram-link-code-${item.projectId}`}
                >
                  <div className="flex flex-col gap-0.5">
                    <span className="text-muted-foreground text-xs">
                      {tr("account.telegram.sendCodeHint")}
                    </span>
                    <code className="font-mono text-sm font-medium">
                      /start {item.linkCode}
                    </code>
                  </div>
                  <Button
                    size="sm"
                    variant="minimal"
                    onClick={() => void copyCommand(item.linkCode!)}
                  >
                    <Copy className="size-3.5" aria-hidden="true" />
                    {tr("account.telegram.copy")}
                  </Button>
                </div>
              )}

              {item.linked && (
                <div className="flex items-center justify-between gap-3 border-t pt-3">
                  <div className="flex flex-col gap-0.5">
                    <span className="text-xs font-medium">
                      {tr("account.telegram.forwardPrompts")}
                    </span>
                    <span className="text-muted-foreground text-xs">
                      {tr("account.telegram.forwardPrompts.description")}
                    </span>
                  </div>
                  <Switch
                    checked={item.forwardPromptReplies}
                    disabled={toggleForward.loading}
                    onCheckedChange={(checked) =>
                      void toggleForward.run(item.projectId, checked)
                    }
                    aria-label={tr("account.telegram.forwardPrompts")}
                    data-testid={`telegram-forward-${item.projectId}`}
                  />
                </div>
              )}
            </CardContent>
          </Card>
        ))}
      </div>
    </AccountPage>
  );
};

export default AccountTelegram;
